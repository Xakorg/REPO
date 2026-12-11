/** Interactive Android five-tab and BDFOS two-page watch mockups. */
import { copyText, parseOutboxCode, sanitizeWatchText, toast } from './ui.js';

const PHONE_TITLES = {
  home: 'Home',
  faces: 'Faces & OS',
  notify: 'Notify & Mail',
  automate: 'Automate',
  sync: 'Sync & API'
};

const TRACKS = [
  { title: 'Emerald Lines', artist: 'BDF Sessions' },
  { title: 'Dublin Rain', artist: 'North Quay' },
  { title: 'Night Run', artist: 'Vela Drive' }
];

const MAILS = [
  {
    from: 'Mum',
    subject: 'Dinner Sunday?',
    time: '18:20',
    body: 'Are you coming over on Sunday? I am doing the roast for six. Let me know by Friday so I can get the shopping in.'
  },
  {
    from: 'GitHub',
    subject: 'BandForge CI passed',
    time: '16:04',
    body: 'The repack job finished in 42 seconds. Size 638121 bytes, magic 0x1234A55A and trailer 44 1E 00 all match.'
  },
  {
    from: 'LUAS',
    subject: 'Service update',
    time: '08:11',
    body: 'Green Line is running normally through Ranelagh. Allow an extra five minutes for the Dundrum connection.'
  }
];

function encodeBase32(value) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes = [...String(value)].map((char) => char.charCodeAt(0) & 0xff);
  let bits = 0;
  let buffer = 0;
  let out = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return out;
}

function gmailMarkup() {
  return (
    '<div class="watch-list" data-gmail-list>' +
    MAILS.map(
      (mail, index) =>
        '<button class="watch-row" type="button" data-mail="' +
        index +
        '"><span class="watch-unread" aria-hidden="true"></span><span class="watch-row__copy"><strong>' +
        mail.from +
        '</strong><small>' +
        mail.subject +
        '</small></span><span class="watch-row__time">' +
        mail.time +
        '</span></button>'
    ).join('') +
    '</div><div class="watch-reader" data-gmail-reader hidden></div>'
  );
}

function chatMarkup() {
  return (
    '<div class="watch-chooser" data-chat-chooser>' +
    '<p class="watch-label">CHOOSE PLATFORM</p>' +
    '<button class="watch-cta" type="button" data-chat-platform="gchat">Google Chat</button>' +
    '<button class="watch-cta watch-cta--ghost" type="button" data-chat-platform="discord">Discord</button>' +
    '</div>' +
    '<div class="watch-thread" data-chat-threads="gchat" hidden><p class="watch-label">GOOGLE CHAT</p>' +
    '<button class="watch-row" type="button" data-watch-toast="Google Chat thread opened in the Android app preview."><span class="watch-row__copy"><strong>Design crew</strong><small>Ridwan: the watch UI is ready</small></span></button>' +
    '<button class="watch-row" type="button" data-watch-toast="Google Chat thread opened in the Android app preview."><span class="watch-row__copy"><strong>Family</strong><small>Sunday roast at six</small></span></button></div>' +
    '<div class="watch-thread" data-chat-threads="discord" hidden><p class="watch-label">DISCORD</p>' +
    '<button class="watch-row" type="button" data-watch-toast="Discord channel opened in the Android app preview."><span class="watch-row__copy"><strong>#bandforge</strong><small>Build 1.0.0 is on the band</small></span></button>' +
    '<button class="watch-row" type="button" data-watch-toast="Discord channel opened in the Android app preview."><span class="watch-row__copy"><strong>#firmware</strong><small>Trailer bytes verified</small></span></button></div>'
  );
}

function tasksMarkup() {
  return (
    '<p class="watch-label">GOOGLE TASKS - <span data-task-count>2 / 4</span> DONE</p>' +
    '<div class="watch-list">' +
    '<button class="watch-task" type="button" data-task><span class="watch-check" data-task-check>[ ]</span><span>Patch the trailer</span></button>' +
    '<button class="watch-task is-done" type="button" data-task><span class="watch-check" data-task-check>[x]</span><span>Export Mi Fitness log</span></button>' +
    '<button class="watch-task" type="button" data-task><span class="watch-check" data-task-check>[ ]</span><span>Flash BDFOS demo</span></button>' +
    '<button class="watch-task is-done" type="button" data-task><span class="watch-check" data-task-check>[x]</span><span>Read the auth guide</span></button>' +
    '</div><button class="watch-back-inline" type="button" data-watch-toast="Queued for the next phone sync (preview).">SYNC COMPLETIONS</button>'
  );
}

function notesMarkup() {
  return (
    '<div class="watch-tabs"><button class="is-active" type="button" data-notes-tab="gnotes">Gnotes</button><button type="button" data-notes-tab="offline">Offline</button></div>' +
    '<div data-notes-pane="gnotes"><p class="watch-label" id="watch-notes-crumb">NOTES / ROOT</p>' +
    '<div data-notes-root><button class="watch-row" type="button" data-folder="school"><span class="watch-folder">[F]</span><span class="watch-row__copy"><strong>School</strong><small>Maths, Trig notes</small></span></button>' +
    '<button class="watch-row" type="button" data-folder="private"><span class="watch-folder">[F]</span><span class="watch-row__copy"><strong>Private</strong><small>2 notes</small></span></button>' +
    '<button class="watch-row" type="button" data-watch-toast="Note reader opened in the watch preview."><span class="watch-folder">[N]</span><span class="watch-row__copy"><strong>Ideas</strong><small>watch UI sketches</small></span></button></div>' +
    '<div data-notes-view="school" hidden><button class="watch-back-inline" type="button" data-notes-back>BACK</button><p class="watch-label">SCHOOL</p>' +
    '<button class="watch-row" type="button" data-folder="maths"><span class="watch-folder">[F]</span><span class="watch-row__copy"><strong>Maths</strong><small>1 note</small></span></button>' +
    '<button class="watch-row" type="button" data-watch-toast="Trig notes opened in the watch preview."><span class="watch-folder">[N]</span><span class="watch-row__copy"><strong>Trig notes</strong><small>sin cos tan</small></span></button></div>' +
    '<div data-notes-view="private" hidden><button class="watch-back-inline" type="button" data-notes-back>BACK</button><p class="watch-label">PRIVATE</p>' +
    '<button class="watch-row" type="button" data-watch-toast="Private note opened in the watch preview."><span class="watch-folder">[N]</span><span class="watch-row__copy"><strong>Gift list</strong><small>local only</small></span></button></div></div>' +
    '<div data-notes-pane="offline" hidden><p class="watch-label">OFFLINE / LOCAL ONLY</p>' +
    '<button class="watch-row" type="button" data-watch-toast="Offline note opened in the watch preview."><span class="watch-folder">[N]</span><span class="watch-row__copy"><strong>Packing</strong><small>band, charger, log</small></span></button>' +
    '<button class="watch-row" type="button" data-watch-toast="Offline folder opened in the watch preview."><span class="watch-folder">[F]</span><span class="watch-row__copy"><strong>Drafts</strong><small>3 local notes</small></span></button></div>'
  );
}

function calendarMarkup() {
  return (
    '<div data-cal-level="weeks"><p class="watch-label">WEEKS</p>' +
    '<button class="watch-row" type="button" data-week="Dec 1 - 7"><span class="watch-row__copy"><strong>Dec 1 - 7</strong><small>9 events</small></span></button>' +
    '<button class="watch-row is-today" type="button" data-week="Dec 8 - 14"><span class="watch-row__copy"><strong>Dec 8 - 14</strong><small>12 events</small></span><span class="watch-row__time">THIS</span></button>' +
    '<button class="watch-row" type="button" data-week="Dec 15 - 21"><span class="watch-row__copy"><strong>Dec 15 - 21</strong><small>7 events</small></span></button></div>' +
    '<div data-cal-level="days" hidden><button class="watch-back-inline" type="button" data-cal-back="weeks">BACK</button><p class="watch-label" id="watch-cal-week">DEC 8 - 14</p>' +
    '<button class="watch-row is-today" type="button" data-day="Mon 08"><span class="watch-row__copy"><strong>Mon 08</strong><small>3 events</small></span></button>' +
    '<button class="watch-row" type="button" data-day="Tue 09"><span class="watch-row__copy"><strong>Tue 09</strong><small>1 event</small></span></button>' +
    '<button class="watch-row" type="button" data-day="Wed 10"><span class="watch-row__copy"><strong>Wed 10</strong><small>4 events</small></span></button>' +
    '<button class="watch-row" type="button" data-day="Thu 11"><span class="watch-row__copy"><strong>Thu 11</strong><small>2 events</small></span></button></div>' +
    '<div data-cal-level="day" hidden><button class="watch-back-inline" type="button" data-cal-back="days">BACK</button><p class="watch-label" id="watch-cal-day">MON 08</p>' +
    '<div class="watch-agenda"><p>09:00 <strong>Standup</strong><small>Meet</small></p><p>13:30 <strong>Dentist</strong><small>Ranelagh</small></p><p>19:00 <strong>Roast</strong><small>Mum</small></p></div></div>'
  );
}

function musicMarkup() {
  return (
    '<div class="watch-music"><p class="watch-label">BDF MUSIC</p><p class="watch-track" id="watch-music-title">' +
    TRACKS[0].title +
    '</p><p class="watch-artist" id="watch-music-artist">' +
    TRACKS[0].artist +
    '</p><div class="watch-progress"><span></span></div>' +
    '<div class="watch-transport"><button type="button" data-music-prev aria-label="Previous track">PREV</button><button type="button" data-music-toggle>PAUSE</button><button type="button" data-music-next aria-label="Next track">NEXT</button></div>' +
    '<label class="watch-slider">Headphones <input type="range" min="0" max="100" value="64" data-volume="headphones"><span data-volume-fill="headphones">64</span></label>' +
    '<label class="watch-slider">Speaker <input type="range" min="0" max="100" value="28" data-volume="speaker"><span data-volume-fill="speaker">28</span></label></div>'
  );
}

function remoteMarkup() {
  return (
    '<div class="watch-remote"><p class="watch-label">TARGET <span id="watch-remote-target">LG TV</span></p>' +
    '<div class="watch-targets"><button class="is-active" type="button" data-remote-target="LG TV">LG TV</button><button type="button" data-remote-target="Apple TV">Apple TV</button><button type="button" data-remote-target="PC">PC</button></div>' +
    '<div class="watch-dpad"><button type="button" data-remote-key="UP">UP</button><button type="button" data-remote-key="LEFT">LT</button><button class="watch-dpad__ok" type="button" data-remote-key="OK">OK</button><button type="button" data-remote-key="RIGHT">RT</button><button type="button" data-remote-key="DOWN">DN</button></div>' +
    '<div class="watch-remote-keys"><button type="button" data-remote-key="BACK">BACK</button><button type="button" data-remote-key="HOME">HOME</button><button type="button" data-remote-key="PLAY">PLAY</button><button type="button" data-remote-key="VOL+">VOL+</button><button type="button" data-remote-key="VOL-">VOL-</button></div>' +
    '<p class="watch-status-line" id="watch-remote-status">LG TV ready</p></div>'
  );
}

function gamesMarkup() {
  return (
    '<p class="watch-label">GAMES ARCADE</p><div class="watch-games">' +
    '<button type="button" data-game="Snake"><strong>Snake</strong><small>HI 42</small></button>' +
    '<button type="button" data-game="2048"><strong>2048</strong><small>HI 1024</small></button>' +
    '<button type="button" data-game="Flappy Orb"><strong>Flappy Orb</strong><small>HI 11</small></button>' +
    '<button type="button" data-game="Penalty"><strong>Penalty</strong><small>HI 5/5</small></button></div>' +
    '<p class="watch-status-line" id="watch-game-status">Tap a game, then flash BDFOS to play.</p>'
  );
}

const WATCH_APPLETS = {
  gmail: { title: 'BandForge Mail', html: gmailMarkup },
  chat: { title: 'BandForge Chat', html: chatMarkup },
  tasks: { title: 'BandForge Tasks', html: tasksMarkup },
  notes: { title: 'BandForge Notes', html: notesMarkup },
  calendar: { title: 'BandForge Calendar', html: calendarMarkup },
  music: { title: 'BandForge Music', html: musicMarkup },
  remote: { title: 'BandForge Remote', html: remoteMarkup },
  games: { title: 'BandForge Games', html: gamesMarkup }
};

function initialiseClock() {
  const clock = document.getElementById('watch-clock');
  if (!clock) return;
  const update = () => {
    const now = new Date();
    clock.textContent = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  };
  update();
  setInterval(update, 30_000);
}

export function initMockups({ onOpenStore } = {}) {
  const phone = document.querySelector('[data-phone]');
  const watch = document.querySelector('[data-watch]');

  if (phone) {
    const tabs = [...phone.querySelectorAll('[data-phone-tab]')];
    const panels = [...phone.querySelectorAll('[data-phone-panel]')];
    const title = document.getElementById('phone-title');

    const activate = (name) => {
      for (const tab of tabs) {
        const active = tab.getAttribute('data-phone-tab') === name;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
        tab.tabIndex = active ? 0 : -1;
      }
      for (const panel of panels) {
        panel.classList.toggle('is-active', panel.getAttribute('data-phone-panel') === name);
        panel.hidden = panel.getAttribute('data-phone-panel') !== name;
      }
      if (title) title.textContent = PHONE_TITLES[name] || 'BandForge';
    };

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activate(tab.getAttribute('data-phone-tab')));
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        const step = event.key === 'ArrowRight' ? 1 : -1;
        const next = tabs[(index + step + tabs.length) % tabs.length];
        activate(next.getAttribute('data-phone-tab'));
        next.focus();
      });
    });

    const pause = document.getElementById('phone-pause');
    const deviceStatus = document.getElementById('phone-device-status');
    const deviceNote = document.getElementById('phone-device-note');
    if (pause) {
      pause.addEventListener('change', () => {
        if (deviceStatus) deviceStatus.textContent = pause.checked ? 'Paused' : 'Connected';
        if (deviceNote) {
          deviceNote.textContent = pause.checked
            ? 'BLE handed to Mi Fitness. Re-enable to keep BandForge connected.'
            : 'BLE owned by BandForge. Mi Fitness stays disconnected.';
        }
        toast(pause.checked ? 'Preview: BandForge paused so Mi Fitness can connect.' : 'Preview: BandForge resumed BLE control.', 'info');
      });
    }

    phone.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-phone-action]') : null;
      if (target) {
        const label = target.getAttribute('data-phone-action');
        toast('Preview only: "' + label + '" is sent over BLE by the Android app.', 'info');
      }
      const storeLink = event.target instanceof Element ? event.target.closest('[data-open-store]') : null;
      if (storeLink) {
        const filter = storeLink.getAttribute('data-open-store') || 'all';
        if (typeof onOpenStore === 'function') onOpenStore(filter);
      }
    });

    const typing = document.getElementById('phone-typing-input');
    const typingCount = document.getElementById('phone-typing-count');
    const typingNote = document.getElementById('phone-typing-note');
    if (typing) {
      typing.addEventListener('input', () => {
        const sanitized = sanitizeWatchText(typing.value, 160);
        if (typingCount) typingCount.textContent = sanitized.length + ' / 160';
        if (typingNote) {
          typingNote.textContent =
            sanitized !== typing.value.trim()
              ? 'Non-ASCII characters were folded or removed for watch font 4163.'
              : 'Pure ASCII - ready for the exclusive keyboard relay.';
        }
      });
      typing.dispatchEvent(new Event('input'));
    }

    const scribble = document.getElementById('phone-scribble');
    const scribbleStatus = document.getElementById('phone-scribble-status');
    if (scribble) {
      const context = scribble.getContext('2d');
      context.fillStyle = '#07100c';
      context.fillRect(0, 0, scribble.width, scribble.height);
      context.strokeStyle = '#34d399';
      context.lineWidth = 3;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      let drawing = false;
      let strokes = 0;
      const point = (event) => {
        const rect = scribble.getBoundingClientRect();
        return {
          x: ((event.clientX - rect.left) / rect.width) * scribble.width,
          y: ((event.clientY - rect.top) / rect.height) * scribble.height
        };
      };
      scribble.addEventListener('pointerdown', (event) => {
        drawing = true;
        strokes += 1;
        scribble.setPointerCapture(event.pointerId);
        const p = point(event);
        context.beginPath();
        context.moveTo(p.x, p.y);
        if (scribbleStatus) scribbleStatus.textContent = strokes + ' stroke' + (strokes === 1 ? '' : 's') + ' - ML Kit ready';
      });
      scribble.addEventListener('pointermove', (event) => {
        if (!drawing) return;
        const p = point(event);
        context.lineTo(p.x, p.y);
        context.stroke();
      });
      const stop = () => {
        drawing = false;
      };
      scribble.addEventListener('pointerup', stop);
      scribble.addEventListener('pointercancel', stop);
      scribble.addEventListener('pointerleave', stop);
      const clear = document.getElementById('phone-scribble-clear');
      if (clear) {
        clear.addEventListener('click', () => {
          context.fillStyle = '#07100c';
          context.fillRect(0, 0, scribble.width, scribble.height);
          strokes = 0;
          if (scribbleStatus) scribbleStatus.textContent = '0 strokes - draw a word';
        });
      }
    }

    for (const slider of phone.querySelectorAll('[data-volume]')) {
      const update = () => {
        const output = phone.querySelector('[data-volume-fill="' + slider.getAttribute('data-volume') + '"]');
        if (output) output.textContent = slider.value;
      };
      slider.addEventListener('input', update);
      update();
    }

    const apiKey = 'bdf_live_' + randomHex(12);
    const apiNode = document.getElementById('phone-api-key');
    const apiReveal = document.getElementById('phone-api-reveal');
    const apiCopy = document.getElementById('phone-api-copy');
    let apiVisible = false;
    const paintApi = () => {
      if (!apiNode) return;
      apiNode.textContent = apiVisible ? apiKey : 'bdf_live_' + '*'.repeat(16);
      if (apiReveal) apiReveal.textContent = apiVisible ? 'Hide' : 'Reveal';
    };
    if (apiReveal) {
      apiReveal.addEventListener('click', () => {
        apiVisible = !apiVisible;
        paintApi();
      });
    }
    if (apiCopy) {
      apiCopy.addEventListener('click', async () => {
        const ok = await copyText(apiKey);
        toast(ok ? 'Preview API key copied. It is generated in this tab.' : 'Clipboard blocked.', ok ? 'success' : 'error');
      });
    }
    paintApi();

    const outbox = document.getElementById('phone-outbox-code');
    const apply = document.getElementById('phone-outbox-apply');
    const result = document.getElementById('phone-outbox-result');
    const sample = document.getElementById('phone-outbox-sample');
    if (sample && outbox) {
      sample.addEventListener('click', () => {
        outbox.value = [
          'R.42.' + encodeBase32('On my way'),
          'T.7',
          'C.LG.' + encodeBase32('VOL_UP'),
          'N.' + encodeBase32('Milk') + '.' + encodeBase32('Semi skimmed')
        ].join(';');
      });
    }
    if (apply && outbox && result) {
      apply.addEventListener('click', () => {
        const parsed = parseOutboxCode(outbox.value);
        if (!parsed.ok) {
          result.innerHTML = '<p class="form-error">' + parsed.error + '</p>';
          return;
        }
        result.innerHTML =
          '<p class="mini-label">' +
          parsed.records.length +
          ' record' +
          (parsed.records.length === 1 ? '' : 's') +
          ' applied</p><ul class="outbox-list">' +
          parsed.records
            .map((record) => '<li><strong>' + record.label + '</strong><span>' + record.detail + '</span></li>')
            .join('') +
          '</ul>';
        toast('Outbox code parsed locally and applied to the preview.', 'success');
      });
    }
  }

  if (watch) {
    initialiseClock();
    const pages = [...watch.querySelectorAll('[data-watch-page]')];
    const dots = [...watch.querySelectorAll('[data-watch-dot]')];
    const prev = watch.querySelector('[data-watch-prev]');
    const next = watch.querySelector('[data-watch-next]');
    const hint = document.getElementById('watch-hint');
    const applet = watch.querySelector('[data-watch-applet]');
    const appletTitle = document.getElementById('watch-applet-title');
    const appletBody = document.getElementById('watch-applet-body');
    const back = document.getElementById('watch-back');
    const viewport = watch.querySelector('.watch-viewport');
    let current = 0;
    let appletOpen = false;

    const showPage = (index) => {
      current = (index + pages.length) % pages.length;
      pages.forEach((page, pageIndex) => page.classList.toggle('is-active', pageIndex === current));
      dots.forEach((dot, dotIndex) => dot.classList.toggle('is-active', dotIndex === current));
      if (hint) hint.textContent = 'Swipe or use arrows - page ' + (current + 1) + ' / 2';
    };

    const openApplet = (id) => {
      const definition = WATCH_APPLETS[id];
      if (!definition) return;
      appletOpen = true;
      if (appletTitle) appletTitle.textContent = definition.title;
      if (appletBody) appletBody.innerHTML = definition.html();
      if (applet) applet.hidden = false;
      pages.forEach((page) => page.classList.add('is-hidden'));
      const nav = watch.querySelector('.watch-nav');
      if (nav) nav.hidden = true;
      if (hint) hint.textContent = 'Tap BACK to return to the launcher';
      wireApplet(appletBody);
    };

    const closeApplet = () => {
      appletOpen = false;
      if (applet) applet.hidden = true;
      pages.forEach((page) => page.classList.remove('is-hidden'));
      const nav = watch.querySelector('.watch-nav');
      if (nav) nav.hidden = false;
      showPage(current);
    };

    const wireApplet = (root) => {
      if (!root) return;
      root.onclick = (event) => {
        const target = event.target instanceof Element ? event.target.closest('[data-watch-toast], [data-mail], [data-gmail-back], [data-chat-platform], [data-task], [data-notes-tab], [data-folder], [data-notes-back], [data-week], [data-day], [data-cal-back], [data-music-toggle], [data-music-prev], [data-music-next], [data-remote-target], [data-remote-key], [data-game]') : null;
        if (!target) return;

        if (target.hasAttribute('data-watch-toast')) {
          toast(target.getAttribute('data-watch-toast'), 'info');
          return;
        }

        if (target.hasAttribute('data-mail')) {
          const mail = MAILS[Number(target.getAttribute('data-mail'))];
          const list = root.querySelector('[data-gmail-list]');
          const reader = root.querySelector('[data-gmail-reader]');
          if (!mail || !reader || !list) return;
          list.hidden = true;
          reader.hidden = false;
          reader.innerHTML =
            '<p class="watch-label">' +
            mail.from +
            ' / ' +
            mail.time +
            '</p><p class="watch-reader__subject">' +
            mail.subject +
            '</p><p class="watch-reader__body">' +
            mail.body +
            '</p><div class="watch-actions"><button type="button" data-watch-toast="Reply queued in the watch outbox (preview).">REPLY</button><button type="button" data-gmail-back>BACK</button></div>';
          return;
        }

        if (target.hasAttribute('data-gmail-back')) {
          const list = root.querySelector('[data-gmail-list]');
          const reader = root.querySelector('[data-gmail-reader]');
          if (list && reader) {
            list.hidden = false;
            reader.hidden = true;
          }
          return;
        }

        if (target.hasAttribute('data-chat-platform')) {
          const platform = target.getAttribute('data-chat-platform');
          root.querySelector('[data-chat-chooser]').hidden = true;
          for (const thread of root.querySelectorAll('[data-chat-threads]')) {
            thread.hidden = thread.getAttribute('data-chat-threads') !== platform;
          }
          return;
        }

        if (target.hasAttribute('data-task')) {
          target.classList.toggle('is-done');
          const mark = target.querySelector('[data-task-check]');
          if (mark) mark.textContent = target.classList.contains('is-done') ? '[x]' : '[ ]';
          const tasks = [...root.querySelectorAll('[data-task]')];
          const done = tasks.filter((task) => task.classList.contains('is-done')).length;
          const count = root.querySelector('[data-task-count]');
          if (count) count.textContent = done + ' / ' + tasks.length;
          return;
        }

        if (target.hasAttribute('data-notes-tab')) {
          const tab = target.getAttribute('data-notes-tab');
          for (const button of root.querySelectorAll('[data-notes-tab]')) button.classList.toggle('is-active', button === target);
          for (const pane of root.querySelectorAll('[data-notes-pane]')) pane.hidden = pane.getAttribute('data-notes-pane') !== tab;
          return;
        }

        if (target.hasAttribute('data-folder')) {
          const folder = target.getAttribute('data-folder');
          const view = root.querySelector('[data-notes-view="' + folder + '"]');
          if (!view) {
            toast('That folder is empty in the preview.', 'info');
            return;
          }
          const rootView = root.querySelector('[data-notes-root]');
          if (rootView) rootView.hidden = true;
          for (const candidate of root.querySelectorAll('[data-notes-view]')) candidate.hidden = candidate !== view;
          const crumb = root.querySelector('#watch-notes-crumb');
          if (crumb) crumb.textContent = 'NOTES / ' + folder.toUpperCase();
          return;
        }

        if (target.hasAttribute('data-notes-back')) {
          const rootView = root.querySelector('[data-notes-root]');
          if (rootView) rootView.hidden = false;
          for (const view of root.querySelectorAll('[data-notes-view]')) view.hidden = true;
          const crumb = root.querySelector('#watch-notes-crumb');
          if (crumb) crumb.textContent = 'NOTES / ROOT';
          return;
        }

        if (target.hasAttribute('data-week')) {
          const week = target.getAttribute('data-week');
          for (const level of root.querySelectorAll('[data-cal-level]')) level.hidden = level.getAttribute('data-cal-level') !== 'days';
          const label = root.querySelector('#watch-cal-week');
          if (label) label.textContent = week.toUpperCase();
          return;
        }

        if (target.hasAttribute('data-day')) {
          const day = target.getAttribute('data-day');
          for (const level of root.querySelectorAll('[data-cal-level]')) level.hidden = level.getAttribute('data-cal-level') !== 'day';
          const label = root.querySelector('#watch-cal-day');
          if (label) label.textContent = day.toUpperCase();
          return;
        }

        if (target.hasAttribute('data-cal-back')) {
          const level = target.getAttribute('data-cal-back');
          for (const node of root.querySelectorAll('[data-cal-level]')) node.hidden = node.getAttribute('data-cal-level') !== level;
          return;
        }

        if (target.hasAttribute('data-music-toggle')) {
          const playing = target.classList.toggle('is-playing');
          target.textContent = playing ? 'PAUSE' : 'PLAY';
          return;
        }

        if (target.hasAttribute('data-music-prev') || target.hasAttribute('data-music-next')) {
          const currentTitle = root.querySelector('#watch-music-title');
          const currentArtist = root.querySelector('#watch-music-artist');
          const index = Math.max(0, TRACKS.findIndex((track) => track.title === (currentTitle ? currentTitle.textContent : '')));
          const step = target.hasAttribute('data-music-next') ? 1 : -1;
          const next = TRACKS[(index + step + TRACKS.length) % TRACKS.length];
          if (currentTitle) currentTitle.textContent = next.title;
          if (currentArtist) currentArtist.textContent = next.artist;
          return;
        }

        if (target.hasAttribute('data-remote-target')) {
          const name = target.getAttribute('data-remote-target');
          for (const button of root.querySelectorAll('[data-remote-target]')) button.classList.toggle('is-active', button === target);
          const label = root.querySelector('#watch-remote-target');
          if (label) label.textContent = name;
          const status = root.querySelector('#watch-remote-status');
          if (status) status.textContent = name + ' ready';
          return;
        }

        if (target.hasAttribute('data-remote-key')) {
          const key = target.getAttribute('data-remote-key');
          const name = root.querySelector('#watch-remote-target') ? root.querySelector('#watch-remote-target').textContent : 'TV';
          const status = root.querySelector('#watch-remote-status');
          if (status) status.textContent = name + ' / ' + key + ' sent (preview)';
          return;
        }

        if (target.hasAttribute('data-game')) {
          const game = target.getAttribute('data-game');
          for (const button of root.querySelectorAll('[data-game]')) button.classList.toggle('is-active', button === target);
          const status = root.querySelector('#watch-game-status');
          if (status) status.textContent = game + ' selected - flash BDFOS to play.';
        }
      };

      root.oninput = (event) => {
        const slider = event.target instanceof Element ? event.target.closest('[data-volume]') : null;
        if (!slider) return;
        const name = slider.getAttribute('data-volume');
        const output = root.querySelector('[data-volume-fill="' + name + '"]');
        if (output) output.textContent = slider.value;
      };
    };

    for (const tile of watch.querySelectorAll('[data-applet]')) {
      tile.addEventListener('click', () => openApplet(tile.getAttribute('data-applet')));
    }
    if (back) back.addEventListener('click', closeApplet);
    if (prev) prev.addEventListener('click', () => showPage(current - 1));
    if (next) next.addEventListener('click', () => showPage(current + 1));
    for (const dot of dots) {
      dot.addEventListener('click', () => showPage(Number(dot.getAttribute('data-watch-dot'))));
    }

    if (viewport) {
      let startX = 0;
      let tracking = false;
      viewport.addEventListener('pointerdown', (event) => {
        if (appletOpen) return;
        tracking = true;
        startX = event.clientX;
      });
      viewport.addEventListener('pointerup', (event) => {
        if (!tracking || appletOpen) return;
        tracking = false;
        const delta = event.clientX - startX;
        if (Math.abs(delta) > 28) showPage(current + (delta < 0 ? 1 : -1));
      });
      viewport.addEventListener('pointercancel', () => {
        tracking = false;
      });
    }

    showPage(0);
  }
}

function randomHex(bytes) {
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    return [...globalThis.crypto.getRandomValues(new Uint8Array(bytes))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return Array.from({ length: bytes * 2 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}
