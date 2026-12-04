// Compatibility shim — VoltraOS platform backend.
//
// The system backend used to be named OOBEManager, as if the OS only existed
// to set itself up. It is now VoltraSystem (VoltraSystem.h/.cpp) and is
// registered as `System` in every host. This header exists only so older
// translation units — notably the frozen desktop_environment/Core/main.cpp,
// which includes "../OOBE_Native/OOBEManager.h" and declares
// `OOBEManager oobeManager;` — keep compiling unchanged. New code must
// include "../platform/VoltraSystem.h" and use the VoltraSystem name directly.
#ifndef VOLTRAOS_OOBEMANAGER_SHIM_H
#define VOLTRAOS_OOBEMANAGER_SHIM_H

#include "../platform/VoltraSystem.h"

using OOBEManager = VoltraSystem;

#endif // VOLTRAOS_OOBEMANAGER_SHIM_H
