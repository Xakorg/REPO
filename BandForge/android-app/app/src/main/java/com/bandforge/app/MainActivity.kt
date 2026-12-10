    val keyboardDevices = remember {
        (0..32).mapNotNull { id -> InputDevice.getDevice(id) }
            .filter { device ->
                (device.sources and InputDevice.SOURCE_KEYBOARD) != 0
            }
    }
