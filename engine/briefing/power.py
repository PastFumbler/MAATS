"""Is this PC on mains power? For the World briefing's daily run, which never runs on battery
(docs/ARCHITECTURE.md, "World briefing (part 2)").

    on_mains()      # True on mains (or a PC with no battery), False on battery or in battery saver, None unknown

Windows' own answer (GetSystemPowerStatus). Anything else, or a failed call, is
None: unknown, which the daily run treats as on battery (it skips).
"""

import sys

NO_BATTERY = 128                    # BatteryFlag: "no system battery" (a desktop)
UNKNOWN = 255
SAVER_ON = 1                        # SystemStatusFlag: battery saver is on


def status_of(ac_line: int, battery_flag: int, saver: int = 0) -> bool | None:
    """The rule, apart from Windows: mains or no battery at all -> True; battery, or battery saver on -> False;
    otherwise (Windows does not know) None."""
    if saver == SAVER_ON:
        return False
    if ac_line == 1:
        return True
    if ac_line == 0:
        return False
    if battery_flag != UNKNOWN and battery_flag & NO_BATTERY:
        return True
    return None


def _read_windows() -> tuple[int, int, int] | None:
    """(ACLineStatus, BatteryFlag, SystemStatusFlag), or None when it cannot be read."""
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    class _PowerStatus(ctypes.Structure):
        _fields_ = [("ACLineStatus", ctypes.c_ubyte), ("BatteryFlag", ctypes.c_ubyte),
                    ("BatteryLifePercent", ctypes.c_ubyte), ("SystemStatusFlag", ctypes.c_ubyte),
                    ("BatteryLifeTime", wintypes.DWORD), ("BatteryFullLifeTime", wintypes.DWORD)]

    try:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        call = kernel.GetSystemPowerStatus
        call.argtypes = [ctypes.POINTER(_PowerStatus)]
        call.restype = wintypes.BOOL
        status = _PowerStatus()
        if not call(ctypes.byref(status)):
            return None
        return status.ACLineStatus, status.BatteryFlag, status.SystemStatusFlag
    except (OSError, AttributeError):
        return None


def on_mains(read=_read_windows) -> bool | None:
    """True, False or None (unknown). `read` gives (ACLineStatus, BatteryFlag, SystemStatusFlag) or None; tests
    pass their own."""
    try:
        found = read()
    except Exception:
        return None
    if found is None:
        return None
    return status_of(*found)
