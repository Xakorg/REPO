#include "ScreenCapture.h"
#include "ScreenCapture_p.h"

#include <QCoreApplication>
#include <QDebug>
#include <QElapsedTimer>
#include <QGuiApplication>
#include <QMutexLocker>
#include <QScreen>
#include <QThread>

#ifdef Q_OS_WIN
#  define WIN32_LEAN_AND_MEAN
#  define NOMINMAX
#  include <windows.h>
#  include <dwmapi.h>
#  include <dxgi1_2.h>
#  include <d3d11.h>
#  pragma comment(lib, "d3d11.lib")
#  pragma comment(lib, "dxgi.lib")
#  pragma comment(lib, "dwmapi.lib")
#  pragma comment(lib, "user32.lib")
#  pragma comment(lib, "gdi32.lib")
#endif

// ----------------------------------------------------------------------------
// VoltraClip - ScreenCapture implementation
//
// Layout:
//   1. Win32 helpers (anonymous namespace)
//   2. CaptureWorker         - the real DXGI / GDI frame pump
//   3. ScreenCapture         - the public QObject VoltraclipEngine drives
//   4. ScreenCapturePrivate  - state hub declared in ScreenCapture_p.h
// ----------------------------------------------------------------------------

namespace {

#ifdef Q_OS_WIN

// Cycling three staging textures keeps the GPU queue full so a slow consumer
// never blocks acquisition. This is the same ring size OBS uses.
constexpr int kStagingRingSize = 3;

struct DxgiContext
{
    ID3D11Device *device = nullptr;
    ID3D11DeviceContext *immediate = nullptr;
    IDXGIOutput *output = nullptr;
    IDXGIOutputDuplication *duplication = nullptr;
    ID3D11Texture2D *staging[kStagingRingSize] = { nullptr, nullptr, nullptr };
    int stagingIndex = 0;

    bool valid() const { return device != nullptr && duplication != nullptr; }

    void release()
    {
        for (int i = 0; i < kStagingRingSize; ++i) {
            if (staging[i]) {
                staging[i]->Release();
                staging[i] = nullptr;
            }
        }
        if (duplication) { duplication->Release(); duplication = nullptr; }
        if (output) { output->Release(); output = nullptr; }
        if (immediate) { immediate->Release(); immediate = nullptr; }
        if (device) { device->Release(); device = nullptr; }
    }
};

bool createDxgiDevice(DxgiContext *ctx, QString *error)
{
    static const D3D_FEATURE_LEVEL kLevels[] = {
        D3D_FEATURE_LEVEL_11_1,
        D3D_FEATURE_LEVEL_11_0,
        D3D_FEATURE_LEVEL_10_1,
        D3D_FEATURE_LEVEL_10_0,
        D3D_FEATURE_LEVEL_9_3
    };

    const HRESULT hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0,
                                         kLevels, ARRAYSIZE(kLevels), D3D11_SDK_VERSION,
                                         &ctx->device, nullptr, &ctx->immediate);
    if (FAILED(hr)) {
        if (error) {
            *error = QStringLiteral("D3D11CreateDevice failed (0x%1). This GPU driver did not "
                                    "provide a Direct3D 11 device, so VoltraClip cannot use DXGI "
                                    "Desktop Duplication.")
                         .arg(static_cast<uint>(hr), 8, 16, QLatin1Char('0'));
        }
        ctx.release();
        return false;
    }
    return true;
}

bool selectOutput(DxgiContext *ctx, int adapterIndex, int displayIndex, QString *error)
{
    IDXGIFactory1 *factory = nullptr;
    if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) || !factory) {
        if (error)
            *error = QStringLiteral("CreateDXGIFactory1 failed. DXGI 1.2 is unavailable here.");
        return false;
    }

    IDXGIAdapter1 *adapter = nullptr;
    const HRESULT enumHr = factory->EnumAdapters1(static_cast<UINT>(adapterIndex), &adapter);
    factory->Release();
    if (FAILED(enumHr) || !adapter) {
        if (error)
            *error = QStringLiteral("No DXGI adapter at index %1.").arg(adapterIndex);
        return false;
    }

    IDXGIOutput *output = nullptr;
    int seen = 0;
    for (UINT i = 0;; ++i) {
        IDXGIOutput *candidate = nullptr;
        if (FAILED(adapter->EnumOutputs(i, &candidate)) || !candidate)
            break;
        if (seen == displayIndex) {
            output = candidate;
            break;
        }
        candidate->Release();
        ++seen;
    }
    adapter->Release();

    if (!output) {
        if (error) {
            *error = QStringLiteral("Display index %1 is not attached to adapter %2. It may have "
                                    "been unplugged since the source list was built.")
                         .arg(displayIndex).arg(adapterIndex);
        }
        return false;
    }
    ctx->output = output;
    return true;
}

QRect windowExtendedBounds(quintptr hwnd)
{
    RECT bounds = {};
    if (SUCCEEDED(DwmGetWindowAttribute(reinterpret_cast<HWND>(hwnd),
                                         DWMWA_EXTENDED_FRAME_BOUNDS,
                                         &bounds, sizeof(bounds)))) {
        return QRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    }
    RECT plain = {};
    if (GetWindowRect(reinterpret_cast<HWND>(hwnd), &plain)) {
        return QRect(plain.left, plain.top, plain.right - plain.left, plain.bottom - plain.top);
    }
    return {};
}

void fillBitmapInfo(BITMAPINFO *info, const QSize &size)
{
    info->bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info->bmiHeader.biWidth = size.width();
    info->bmiHeader.biHeight = -size.height(); // top-down, matches QImage
    info->bmiHeader.biPlanes = 1;
    info->bmiHeader.biBitCount = 32;
    info->bmiHeader.biCompression = BI_RGB;
}

void cropFrameToRegion(QImage *frame, const QRect &region, const QRect &desktopRect)
{
    if (region.isEmpty() || region == desktopRect)
        return;
    const QRect local = region.translated(-desktopRect.topLeft()).intersected(frame->rect());
    if (local.isEmpty() || local == frame->rect())
        return;
    *frame = frame->copy(local);
}

#endif // Q_OS_WIN

} // namespace

// ============================================================================
// CaptureWorker - the real frame pump
// ============================================================================
// A plain QThread subclass with no Q_OBJECT: it only overrides run() and talks
// to the GUI thread through ScreenCapturePrivate's mutex plus queued
// invocations, so AUTOMOC has nothing to generate.
class CaptureWorker : public QThread
{
public:
    explicit CaptureWorker(ScreenCapturePrivate *hub)
        : QThread(nullptr)
        , m_hub(hub)
    {
        setObjectName(QStringLiteral("VoltraClip.Capture"));
    }

protected:
    void run() override
    {
        for (;;) {
            {
                QMutexLocker locker(&m_hub->mutex);
                while (!m_hub->m_stopRequested && !m_hub->m_startRequested)
                    m_hub->wakeCondition.wait(&m_hub->mutex);
                if (m_hub->m_stopRequested)
                    return;
                m_hub->m_startRequested = false;
            }
            captureOnce();
        }
    }

private:
    void captureOnce()
    {
#ifdef Q_OS_WIN
        if (m_hub->m_sourceKind == VoltraSourceKind::Window) {
            captureWindowLoop();
            return;
        }
        captureDisplayLoop();
#else
        m_hub->relayError(QStringLiteral("VoltraClip has no screen capture backend for this "
                                         "platform. Screen recording is unavailable."));
        finish();
#endif
    }

    void finish()
    {
        QMutexLocker locker(&m_hub->mutex);
        m_hub->m_running = false;
        m_hub->wakeCondition.wakeAll();
    }

    bool waitForNextTick()
    {
        QMutexLocker locker(&m_hub->mutex);
        if (m_hub->m_stopRequested) {
            m_hub->m_stopRequested = false;
            return false;
        }
        if (m_hub->m_paused) {
            m_hub->wakeCondition.wait(&m_hub->mutex, 60);
            return m_hub->m_running;
        }
        m_hub->wakeCondition.wait(&m_hub->mutex, m_hub->m_frameIntervalMs);
        if (m_hub->m_stopRequested) {
            m_hub->m_stopRequested = false;
            return false;
        }
        return true;
    }

    // ---- whole display / region: DXGI first, GDI as the honest fallback -----
    void captureDisplayLoop()
    {
        DxgiContext ctx;
        QString error;
        const QRect desktop = virtualDesktopRect();
        if (desktop.isEmpty()) {
            m_hub->relayError(QStringLiteral("No desktop is available to capture."));
            finish();
            return;
        }

        if (createDxgiDevice(&ctx, &error) && selectOutput(&ctx, 0, m_hub->m_displayIndex, &error)) {
            const HRESULT dup = ctx.output->DuplicateOutput(ctx.device, &ctx.duplication);
            if (SUCCEEDED(dup)) {
                DXGI_OUTGOUNDESC outDesc = {};
                ctx.output->GetDesc(&outDesc);
                const QRect physical(
                    outDesc.DesktopCoordinates.left, outDesc.DesktopCoordinates.top,
                    outDesc.DesktopCoordinates.right - outDesc.DesktopCoordinates.left,
                    outDesc.DesktopCoordinates.bottom - outDesc.DesktopCoordinates.top);
                if (prepareStaging(&ctx, physical.size())) {
    m_hub->relayBackend(static_cast<int>(VoltraCaptureBackend::DxgiDesktopDuplication),
                        physical.size(), QString());
                    dxgiLoop(ctx, physical);
                    ctx.release();
                    finish();
                    return;
                }
                error = QStringLiteral("Could not create the staging textures DXGI capture needs.");
            } else {
                error = QStringLiteral("IDXGIOutput::DuplicateOutput failed (0x%1).")
                            .arg(static_cast<uint>(dup), 8, 16, QLatin1Char('0'));
            }
            ctx.release();
        }

        // GDI whole-desktop capture. Real, but CPU bound. We say so loudly.
        m_hub->relayBackend(static_cast<int>(VoltraCaptureBackend::BitBltWindow),
                            desktop.size(), error);
        gdiDesktopLoop(desktop);
    }

    bool prepareStaging(DxgiContext *ctx, const QSize &size)
    {
        for (int i = 0; i < kStagingRingSize; ++i) {
            D3D11_TEXTURE2D_DESC desc = {};
            desc.Width = static_cast<UINT>(size.width());
            desc.Height = static_cast<UINT>(size.height());
            desc.MipLevels = 1;
            desc.ArraySize = 1;
            desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
            desc.SampleDesc.Count = 1;
            desc.Usage = D3D11_USAGE_STAGING;
            desc.BindFlags = 0;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
            if (FAILED(ctx->device->CreateTexture2D(&desc, nullptr, &ctx->staging[i])))
                return false;
        }
        return true;
    }

    // The real DXGI Desktop Duplication frame pump.
    void dxgiLoop(DxgiContext &ctx, const QRect &physicalRect)
    {
        QElapsedTimer clock;
        clock.start();
        int consecutiveTimeouts = 0;
        bool reportedProtectedHint = false;

        for (;;) {
            if (!waitForNextTick())
                return;

            DXGI_OUTGOUNDESC frameInfo = {};
            IDXGIResource *acquiredResource = nullptr;
            const HRESULT hr = ctx.duplication->AcquireNextFrame(0, &frameInfo, &acquiredResource);
            if (hr == DXGI_ERROR_WAIT_TIMEOUT) {
                // No new frame since the last present. At 60 Hz with a 16 ms
                // budget this is normal a few times a second; at 30 misses in a
                // row the display is genuinely not producing frames.
                if (++consecutiveTimeouts > 30) {
                    m_hub->relayError(QStringLiteral("DXGI produced no new frame for half a "
                                                     "second. The display may be asleep, or an "
                                                     "exclusive fullscreen app has taken it."));
                    consecutiveTimeouts = 0;
                }
                continue;
            }
            if (hr == DXGI_ERROR_ACCESS_LOST) {
                m_hub->relayAccessLost(QStringLiteral(
                    "DXGI Desktop Duplication lost access to the display. This happens when an "
                    "exclusive fullscreen application takes the output, or the GPU driver reset."));
                return;
            }
            if (FAILED(hr)) {
                m_hub->relayError(QStringLiteral("IDXGIOutputDuplication::AcquireNextFrame failed "
                                                 "(0x%1). Recording stopped.")
                                      .arg(static_cast<uint>(hr), 8, 16, QLatin1Char('0')));
                return;
            }
            consecutiveTimeouts = 0;

            // Desktop images may carry the protected-content flag. There is no
            // way around it on Windows, so tell the user instead of shipping
            // black frames.
            if (frameInfo.ProtectedDesktopImageData && !reportedProtectedHint) {
                reportedProtectedHint = true;
                m_hub->relayError(QStringLiteral(
                    "This display is showing protected content. DXGI returns black frames for "
                    "it, so protected video will not be recorded."));
            }

            const QSize textureSize(static_cast<int>(frameInfo.DesktopImageInBuffer.Width),
                                    static_cast<int>(frameInfo.DesktopImageInBuffer.Height));
            if (textureSize.isEmpty() || !acquiredResource) {
                if (acquiredResource) {
                    ctx.duplication->ReleaseFrame();
                    acquiredResource->Release();
                }
                continue;
            }

            // AcquireNextFrame hands back a generic DXGI resource. The desktop
            // image is always an ID3D11Texture2D; anything else means the driver
            // is doing something we cannot copy from, so we drop the frame.
            ID3D11Texture2D *acquiredTexture = nullptr;
            const HRESULT qi = acquiredResource->QueryInterface(IID_PPV_ARGS(&acquiredTexture));
            if (FAILED(qi) || !acquiredTexture) {
                acquiredResource->Release();
                ctx.duplication->ReleaseFrame();
                m_hub->relayError(QStringLiteral("The DXGI desktop image was not a D3D11 texture. "
                                                 "This frame was dropped."));
                continue;
            }

            ID3D11_TEXTURE2D_DESC stagingDesc = {};
            ctx.staging[ctx.stagingIndex]->GetDesc(&stagingDesc);
            if (stagingDesc.Width != static_cast<UINT>(textureSize.width()) ||
                stagingDesc.Height != static_cast<UINT>(textureSize.height())) {
                // Mode change mid-capture. Re-create the ring and carry on.
                for (int i = 0; i < kStagingRingSize; ++i) {
                    if (ctx.staging[i]) {
                        ctx.staging[i]->Release();
                        ctx.staging[i] = nullptr;
                    }
                }
                if (!prepareStaging(&ctx, textureSize)) {
                    acquiredTexture->Release();
                    acquiredResource->Release();
                    ctx.duplication->ReleaseFrame();
                    m_hub->relayAccessLost(QStringLiteral(
                        "The display changed resolution mid-recording and VoltraClip could not "
                        "resize its capture buffers."));
                    return;
                }
            }

            ID3D11Texture2D *staging = ctx.staging[ctx.stagingIndex];
            ctx.stagingIndex = (ctx.stagingIndex + 1) % kStagingRingSize;

            ctx.immediate->CopyResource(staging, acquiredTexture);

            D3D11_MAPPED_SUBRESOURCE mapped = {};
            const HRESULT mapHr = ctx.immediate->Map(staging, 0, D3D11_MAP_READ, 0, &mapped);
            if (SUCCEEDED(mapHr)) {
                QImage frame(textureSize, QImage::Format_RGB32);
                const qsizetype bytesPerRow = static_cast<qsizetype>(mapped.RowPitch);
                for (int row = 0; row < textureSize.height(); ++row) {
                    memcpy(frame.scanLine(row),
                           static_cast<const quint8 *>(mapped.pData) + row * bytesPerRow,
                           static_cast<size_t>(textureSize.width()) * 4u);
                }
                ctx.immediate->Unmap(staging, 0);
                cropFrameToRegion(&frame, m_hub->m_region, physicalRect);
                m_hub->relayFrame(frame, clock.nsecsElapsed() / 1000);
            } else {
                m_hub->relayError(QStringLiteral("Mapping the DXGI frame buffer failed (0x%1). "
                                                 "This frame was dropped.")
                                      .arg(static_cast<uint>(mapHr), 8, 16, QLatin1Char('0')));
            }

            acquiredTexture->Release();
            acquiredResource->Release();
            ctx.duplication->ReleaseFrame();
        }
    }

    void gdiDesktopLoop(const QRect &desktop)
    {
        HDC dc = GetDC(nullptr);
        if (!dc) {
            m_hub->relayError(QStringLiteral("GetDC(NULL) returned null. The desktop device "
                                             "context is not available in this session."));
            finish();
            return;
        }

        QElapsedTimer clock;
        clock.start();
        while (waitForNextTick()) {
            QImage frame(desktop.size(), QImage::Format_RGB32);
            if (frame.isNull()) {
                m_hub->relayError(QStringLiteral("Could not allocate a %1x%2 capture buffer.")
                                      .arg(desktop.width()).arg(desktop.height()));
                break;
            }

            HDC memory = CreateCompatibleDC(dc);
            HBITMAP bitmap = memory ? CreateCompatibleBitmap(dc, desktop.width(), desktop.height()) : nullptr;
            HGDIOBJ previous = bitmap ? SelectObject(memory, bitmap) : nullptr;

            if (!bitmap) {
                if (memory)
                    DeleteDC(memory);
                m_hub->relayError(QStringLiteral("CreateCompatibleBitmap failed (Win32 error %1). "
                                                 "The GDI fallback could not get a bitmap.")
                                      .arg(GetLastError()));
                break;
            }

            const BOOL copied = BitBlt(memory, 0, 0, desktop.width(), desktop.height(),
                                       dc, desktop.left(), desktop.top(), SRCCOPY);
            if (copied) {
                BITMAPINFO info = {};
                fillBitmapInfo(&info, desktop);
                GetDIBits(memory, bitmap, 0, static_cast<UINT>(desktop.height()),
                          frame.bits(), &info, DIB_RGB_COLORS);
                cropFrameToRegion(&frame, m_hub->m_region, desktop);
                m_hub->relayFrame(frame, clock.nsecsElapsed() / 1000);
            } else {
                m_hub->relayError(QStringLiteral("BitBlt of the desktop failed (Win32 error %1). "
                                                 "A secure desktop or exclusive fullscreen app may "
                                                 "have taken the display.")
                                      .arg(GetLastError()));
            }

            SelectObject(memory, previous);
            DeleteObject(bitmap);
            DeleteDC(memory);
        }

        ReleaseDC(nullptr, dc);
        finish();
    }

    void captureWindowLoop()
    {
        HDC dc = GetDC(nullptr);
        if (!dc) {
            m_hub->relayError(QStringLiteral("GetDC(NULL) returned null. Window capture is "
                                             "unavailable in this session."));
            finish();
            return;
        }
        m_hub->relayBackend(static_cast<int>(VoltraCaptureBackend::BitBltWindow), QSize(), QString());

        QElapsedTimer clock;
        clock.start();
        QRect lastReported;
        int blackoutWarnings = 0;

        while (waitForNextTick()) {
            const quintptr hwndValue = m_hub->m_windowHandle;
            HWND hwnd = reinterpret_cast<HWND>(hwndValue);
            if (!IsWindow(hwnd)) {
                m_hub->relayAccessLost(QStringLiteral("The captured window was closed."));
                break;
            }
            if (IsIconic(hwnd)) {
                m_hub->relayError(QStringLiteral("The captured window is minimised. Restore it to "
                                                 "keep recording; Windows cannot read a minimised "
                                                 "window."));
                continue;
            }

            const QRect bounds = windowExtendedBounds(hwndValue);
            if (bounds.isEmpty())
                continue;
            if (m_hub->m_trackingWindow && bounds != lastReported) {
                lastReported = bounds;
                m_hub->relayWindowMoved(bounds);
            }

            QImage frame(bounds.size(), QImage::Format_RGB32);
            if (frame.isNull())
                continue;

            HDC memory = CreateCompatibleDC(dc);
            HBITMAP bitmap = memory ? CreateCompatibleBitmap(dc, bounds.width(), bounds.height()) : nullptr;
            HGDIOBJ previous = bitmap ? SelectObject(memory, bitmap) : nullptr;
            if (!bitmap) {
                if (memory)
                    DeleteDC(memory);
                m_hub->relayError(QStringLiteral("CreateCompatibleBitmap failed for the window "
                                                 "(Win32 error %1).").arg(GetLastError()));
                break;
            }

            // PW_RENDERFULLCONTENT is required to capture DirectComposition and
            // DirectWrite windows. Without it modern apps come out black.
            BOOL painted = PrintWindow(hwnd, memory, PW_CLIENTONLY | PW_RENDERFULLCONTENT);
            if (!painted) {
                // A real screen copy fallback. Correct only while the window is
                // not occluded, which is why we call it a fallback.
                painted = BitBlt(memory, 0, 0, bounds.width(), bounds.height(),
                                 dc, bounds.left(), bounds.top(), SRCCOPY);
            }

            if (painted) {
                BITMAPINFO info = {};
                fillBitmapInfo(&info, bounds);
                GetDIBits(memory, bitmap, 0, static_cast<UINT>(bounds.height()),
                          frame.bits(), &info, DIB_RGB_COLORS);
                m_hub->relayBackend(static_cast<int>(VoltraCaptureBackend::BitBltWindow),
                                    frame.size(), QString());
                m_hub->relayFrame(frame, clock.nsecsElapsed() / 1000);
                blackoutWarnings = 0;
            } else {
                if (++blackoutWarnings == 1) {
                    m_hub->relayError(QStringLiteral("Neither PrintWindow nor BitBlt could read the "
                                                     "window (Win32 error %1). Some applications "
                                                     "with DRM protected surfaces refuse both.")
                                          .arg(GetLastError()));
                }
            }

            SelectObject(memory, previous);
            DeleteObject(bitmap);
            DeleteDC(memory);
        }

        ReleaseDC(nullptr, dc);
        finish();
    }

    QRect virtualDesktopRect() const
    {
        if (const QScreen *screen = QGuiApplication::primaryScreen())
            return screen->geometry();
        return {};
    }

    ScreenCapturePrivate *m_hub;
};

// ============================================================================
// ScreenCapture
// ============================================================================

ScreenCapture::ScreenCapture(QObject *parent)
    : QObject(parent)
    , d(new ScreenCapturePrivate(this))
{
}

ScreenCapture::~ScreenCapture()
{
    d->shutdown();
    delete d;
}

bool ScreenCapture::isPlatformSupported()
{
#ifdef Q_OS_WIN
    return GetDC(nullptr) != nullptr;
#else
    return false;
#endif
}

VoltraCaptureBackend ScreenCapture::preferredBackend()
{
    if (!isPlatformSupported())
        return VoltraCaptureBackend::Unsupported;
#ifdef Q_OS_WIN
    QString error;
    if (probeHardwarePath(&error))
        return VoltraCaptureBackend::DxgiDesktopDuplication;
    return VoltraCaptureBackend::BitBltWindow;
#else
    return VoltraCaptureBackend::Unsupported;
#endif
}

bool ScreenCapture::probeHardwarePath(QString *error)
{
#ifdef Q_OS_WIN
    DxgiContext ctx;
    if (!createDxgiDevice(&ctx, error))
        return false;
    if (!selectOutput(&ctx, 0, 0, error)) {
        ctx.release();
        return false;
    }
    const HRESULT hr = ctx.output->DuplicateOutput(ctx.device, &ctx.duplication);
    if (FAILED(hr)) {
        if (error) {
            *error = QStringLiteral("IDXGIOutput::DuplicateOutput failed (0x%1). DXGI Desktop "
                                    "Duplication is refused in this session.")
                         .arg(static_cast<uint>(hr), 8, 16, QLatin1Char('0'));
        }
        ctx.release();
        return false;
    }
    ctx.release();
    return true;
#else
    if (error) {
        *error = QStringLiteral("DXGI Desktop Duplication is Windows-only. VoltraClip has no "
                                "screen capture backend for this platform.");
    }
    return false;
#endif
}

QVector<VoltraDisplayInfo> ScreenCapture::enumerateDisplays()
{
    QVector<VoltraDisplayInfo> result;
#ifdef Q_OS_WIN
    struct EnumerateContext {
        QVector<VoltraDisplayInfo> *out;
        const QList<QScreen *> *screens;
        int cursor;
    };

    struct Helper {
        static BOOL CALLBACK run(HMONITOR monitor, HDC, LPRECT, LPARAM param)
        {
            auto *context = reinterpret_cast<EnumerateContext *>(param);
            MONITORINFOEXW info = {};
            info.cbSize = sizeof(MONITORINFOEXW);
            if (!GetMonitorInfoW(monitor, &info))
                return TRUE;

            VoltraDisplayInfo display;
            display.index = context->out->size();
            display.name = QString::fromWCharArray(info.szDevice);
            display.isPrimary = (info.dwFlags & MONITORINFOF_PRIMARY) != 0;
            display.geometry = QRect(info.rcMonitor.left, info.rcMonitor.top,
                                     info.rcMonitor.right - info.rcMonitor.left,
                                     info.rcMonitor.bottom - info.rcMonitor.top);

            DEVMODEW mode = {};
            mode.dmSize = sizeof(mode);
            if (EnumDisplaySettingsW(display.name.toWCharArray(), ENUM_CURRENT_SETTINGS, &mode)) {
                display.nativePixelSize = QSize(mode.dmPelsWidth, mode.dmPelsHeight);
                display.refreshRate = mode.dmDisplayFrequency;
            }
            if (display.nativePixelSize.isEmpty())
                display.nativePixelSize = display.geometry.size();

            if (context->cursor < context->screens->size()) {
                const QScreen *screen = context->screens->at(context->cursor);
                display.friendlyName = screen->name();
                const QRect logical = screen->geometry();
                display.geometry = QRect(logical.x(), logical.y(),
                                         logical.width(), logical.height());
                ++context->cursor;
            } else {
                display.friendlyName = display.name;
            }

            context->out->append(display);
            return TRUE;
        }
    };

    EnumerateContext context;
    context.out = &result;
    context.screens = &QGuiApplication::screens();
    context.cursor = 0;
    EnumDisplayMonitors(nullptr, nullptr, Helper::run, reinterpret_cast<LPARAM>(&context));
#else
    const QList<QScreen *> screens = QGuiApplication::screens();
    int index = 0;
    for (const QScreen *screen : screens) {
        VoltraDisplayInfo display;
        display.index = index++;
        display.friendlyName = screen->name();
        const QRect geometry = screen->geometry();
        display.geometry = QRect(geometry.x(), geometry.y(), geometry.width(), geometry.height());
        display.nativePixelSize = screen->size() * qRound(screen->devicePixelRatio());
        display.refreshRate = static_cast<int>(qRound(screen->refreshRate()));
        display.isPrimary = (screen == QGuiApplication::primaryScreen());
        // No verified capture path on this platform, so assume protected.
        display.protectedContentLikely = true;
        result.append(display);
    }
#endif
    return result;
}

QVector<VoltraWindowInfo> ScreenCapture::enumerateWindows()
{
    QVector<VoltraWindowInfo> result;
#ifdef Q_OS_WIN
    struct WalkContext {
        QVector<VoltraWindowInfo> *out;
    };

    struct Helper {
        static BOOL CALLBACK run(HWND hwnd, LPARAM param)
        {
            auto *context = reinterpret_cast<WalkContext *>(param);
            if (!IsWindowVisible(hwnd))
                return TRUE;
            if (GetWindow(hwnd, GW_OWNER) != nullptr)
                return TRUE;
            if (GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW)
                return TRUE;

            wchar_t titleBuffer[512] = {};
            const int titleLength = GetWindowTextW(hwnd, titleBuffer, 512);
            if (titleLength <= 0)
                return TRUE;

            VoltraWindowInfo info;
            info.handle = reinterpret_cast<quintptr>(hwnd);
            info.title = QString::fromWCharArray(titleBuffer, titleLength);

            DWORD cloaked = 0;
            if (SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))))
                info.cloaked = cloaked != 0;

            const QRect bounds = windowExtendedBounds(info.handle);
            if (bounds.isEmpty())
                return TRUE;
            info.geometry = bounds;
            info.minimized = IsIconic(hwnd) != FALSE;

            wchar_t className[256] = {};
            GetClassNameW(hwnd, className, 256);
            info.processName = QString::fromWCharArray(className);
            context->out->append(info);
            return TRUE;
        }
    };

    WalkContext context;
    context.out = &result;
    EnumWindows(Helper::run, reinterpret_cast<LPARAM>(&context));
#endif
    return result;
}

bool ScreenCapture::startWholeDisplay(int displayIndex)
{
    return d->start(VoltraSourceKind::WholeDisplay, displayIndex, QRect(), 0, false);
}

bool ScreenCapture::startRegion(const QRect &regionInVirtualDesktop, int preferredDisplayIndex)
{
    if (regionInVirtualDesktop.width() < 16 || regionInVirtualDesktop.height() < 16) {
        d->reportError(QStringLiteral("The selected region is too small. It must be at least "
                                      "16x16 pixels."));
        return false;
    }
    return d->start(VoltraSourceKind::Region, preferredDisplayIndex, regionInVirtualDesktop, 0, false);
}

bool ScreenCapture::startWindow(quintptr windowHandle, bool trackChanges)
{
    if (windowHandle == 0) {
        d->reportError(QStringLiteral("No window was selected."));
        return false;
    }
    return d->start(VoltraSourceKind::Window, -1, QRect(), windowHandle, trackChanges);
}

void ScreenCapture::stop()                 { d->requestStop(); }
void ScreenCapture::pause()                { d->setPaused(true); }
void ScreenCapture::resume()               { d->setPaused(false); }
void ScreenCapture::refreshWindowList()    { emit displaysChanged(); }

bool ScreenCapture::running() const { return d->isRunning(); }
VoltraCaptureBackend ScreenCapture::backend() const { return d->backend; }
QString ScreenCapture::lastError() const { return d->lastError; }
QSize ScreenCapture::sourceSize() const { return d->sourceSize; }
bool ScreenCapture::regionSelectionActive() const { return d->regionSelectionActive(); }
bool ScreenCapture::windowTracking() const { return d->m_trackingWindow; }
QRect ScreenCapture::captureRegion() const { return d->m_region; }
int ScreenCapture::activeDisplayIndex() const { return d->m_displayIndex; }

QVariantMap ScreenCapture::capabilityReport() const
{
    QVariantMap report;
    report.insert(QStringLiteral("platformSupported"), isPlatformSupported());
    report.insert(QStringLiteral("backend"), static_cast<int>(d->backend));
    report.insert(QStringLiteral("backendLabel"), voltraCaptureBackendLabel(d->backend));
    report.insert(QStringLiteral("lastError"), d->lastError);

    QVariantList displays;
    const QVector<VoltraDisplayInfo> list = enumerateDisplays();
    for (const VoltraDisplayInfo &display : list) {
        QVariantMap entry;
        entry.insert(QStringLiteral("index"), display.index);
        entry.insert(QStringLiteral("friendlyName"), display.friendlyName.isEmpty()
                 ? display.name : display.friendlyName);
        entry.insert(QStringLiteral("name"), display.name);
        entry.insert(QStringLiteral("x"), display.geometry.x());
        entry.insert(QStringLiteral("y"), display.geometry.y());
        entry.insert(QStringLiteral("width"), display.geometry.width());
        entry.insert(QStringLiteral("height"), display.geometry.height());
        entry.insert(QStringLiteral("nativeWidth"), display.nativePixelSize.width());
        entry.insert(QStringLiteral("nativeHeight"), display.nativePixelSize.height());
        entry.insert(QStringLiteral("refreshRate"), display.refreshRate);
        entry.insert(QStringLiteral("primary"), display.isPrimary);
        entry.insert(QStringLiteral("protectedContentLikely"), display.protectedContentLikely);
        displays.append(entry);
    }
    report.insert(QStringLiteral("displays"), displays);

    QString probeError;
    const bool hardwareOk = probeHardwarePath(&probeError);
    report.insert(QStringLiteral("hardwarePathAvailable"), hardwareOk);
    report.insert(QStringLiteral("hardwarePathError"), hardwareOk ? QString() : probeError);
    return report;
}

// ============================================================================
// ScreenCapturePrivate
// ============================================================================

ScreenCapturePrivate::ScreenCapturePrivate(ScreenCapture *owner)
    : QObject(owner)
    , m_owner(owner)
{
    m_worker = new CaptureWorker(this);
    m_worker->start();
}

ScreenCapturePrivate::~ScreenCapturePrivate()
{
    shutdown();
}

void ScreenCapturePrivate::shutdown()
{
    if (!m_worker)
        return;
    {
        QMutexLocker locker(&mutex);
        m_stopRequested = true;
        m_running = false;
    }
    wakeCondition.wakeAll();
    if (!m_worker->isFinished())
        m_worker->wait(3000);
    delete m_worker;
    m_worker = nullptr;
}

bool ScreenCapturePrivate::start(VoltraSourceKind kind, int displayIndex, const QRect &region,
                                 quintptr windowHandle, bool trackChanges)
{
    if (!m_worker)
        return false;

    // Resolve "whole display" to a real monitor so the worker never guesses.
    if (kind == VoltraSourceKind::WholeDisplay || kind == VoltraSourceKind::Region) {
        const QVector<VoltraDisplayInfo> displays = ScreenCapture::enumerateDisplays();
        if (displays.isEmpty()) {
            reportError(QStringLiteral("No displays were reported by the window system. "
                                       "VoltraClip cannot capture anything."));
            return false;
        }
        int chosen = displayIndex;
        if (kind == VoltraSourceKind::Region) {
            // The region may cross monitors. We capture the monitor that holds
            // the most of it, which is what every real recorder does.
            int best = 0;
            int bestArea = 0;
            for (const VoltraDisplayInfo &display : displays) {
                const QRect overlap = display.geometry.intersected(region);
                const int area = overlap.width() * overlap.height();
                if (area > bestArea) {
                    bestArea = area;
                    best = display.index;
                }
            }
            chosen = best;
        } else if (chosen < 0 || chosen >= displays.size()) {
            chosen = 0;
            for (const VoltraDisplayInfo &display : displays) {
                if (display.isPrimary) {
                    chosen = display.index;
                    break;
                }
            }
        }
        displayIndex = chosen;
    }

    {
        QMutexLocker locker(&mutex);
        if (m_running) {
            lastError = QStringLiteral("A capture session is already running. Stop it first.");
            locker.unlock();
            reportError(lastError);
            return false;
        }
        m_sourceKind = kind;
        m_displayIndex = displayIndex;
        m_region = region;
        m_windowHandle = windowHandle;
        m_trackingWindow = trackChanges;
        m_paused = false;
        m_stopRequested = false;
        m_startRequested = true;
        backend = VoltraCaptureBackend::None;
    }
    wakeCondition.wakeAll();
    return true;
}

void ScreenCapturePrivate::requestStop()
{
    {
        QMutexLocker locker(&mutex);
        m_stopRequested = true;
    }
    wakeCondition.wakeAll();
}

void ScreenCapturePrivate::setPaused(bool paused)
{
    {
        QMutexLocker locker(&mutex);
        m_paused = paused;
    }
    wakeCondition.wakeAll();
}

void ScreenCapturePrivate::setFrameIntervalMs(int ms)
{
    QMutexLocker locker(&mutex);
    m_frameIntervalMs = qBound(4, ms, 1000);
}

bool ScreenCapturePrivate::regionSelectionActive() const
{
    return m_selectionActive;
}

void ScreenCapturePrivate::reportError(const QString &message)
{
    {
        QMutexLocker locker(&mutex);
        lastError = message;
    }
    QMetaObject::invokeMethod(this, "relayError", Qt::QueuedConnection, Q_ARG(QString, message));
}

void ScreenCapturePrivate::relayFrame(const QImage &frame, qint64 captureTimeUs)
{
    if (frame.isNull())
        return;
    if (frame.size() != sourceSize) {
        sourceSize = frame.size();
        emit m_owner->sourceSizeChanged();
    }
    emit m_owner->frameReady(frame, captureTimeUs);
}

void ScreenCapturePrivate::relayBackend(int backend, const QSize &size, const QString &warning)
{
    {
        QMutexLocker locker(&mutex);
        this->backend = static_cast<VoltraCaptureBackend>(backend);
        if (size.isValid() && !size.isEmpty())
            sourceSize = size;
        m_running = true;
    }
    if (!warning.isEmpty())
        relayError(warning);
    emit m_owner->backendChanged();
    emit m_owner->sourceSizeChanged();
    emit m_owner->runningChanged();
}

void ScreenCapturePrivate::relayAccessLost(const QString &reason)
{
    {
        QMutexLocker locker(&mutex);
        m_running = false;
    }
    emit m_owner->errorOccurred(reason);
    emit m_owner->accessLost(reason);
    emit m_owner->runningChanged();
}

void ScreenCapturePrivate::relayWindowMoved(const QRect &geometry)
{
    emit m_owner->trackedWindowMoved(geometry);
}

void ScreenCapturePrivate::relayError(const QString &message)
{
    {
        QMutexLocker locker(&mutex);
        lastError = message;
    }
    emit m_owner->errorOccurred(message);
}
