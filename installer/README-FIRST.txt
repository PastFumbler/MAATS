Planeteer - MAATS: a live tracker of ships and planes
====================================================

For Windows 10 or 11, 64-bit. No administrator rights needed.

To install
----------

1. Double-click Install (Install.cmd) in this folder.

   Windows may say "Windows protected your PC", because the app is new and
   not signed with a paid certificate: click More info, then Run anyway.

   If it says "Please extract the zip first": right-click the zip, choose
   Extract All, then Extract, and double-click Install in the new folder.

2. A small black window installs the app (a few seconds), asks whether you
   want a desktop shortcut (Enter means yes), and offers to start it.

3. You can delete the zip and this folder afterwards.

Start it from the Start menu: Planeteer - MAATS.

The first time
--------------

The map is empty, because maps are big and you choose which one to download:
open Settings (the gear), Data, Map library, and press Download on a street
map ("Detailed" is the one we recommend). For ships' destinations, also press
Download place lists on the same tab.

Your maps, settings and keys
----------------------------

They live in %LOCALAPPDATA%\MAATS, never in the program's folder. Installing
again, or uninstalling, keeps them (uninstalling asks first, and deletes them
only if you type YES).

To uninstall
------------

Windows Settings, Apps, Installed apps, Planeteer - MAATS, Uninstall.

If it does not start
--------------------

- Windows 11's Smart App Control, when it is on, blocks apps that are not
  signed with a paid certificate, and this one is not: the app then shows a
  message naming it.
- On some older Windows 10 PCs Microsoft's free WebView2 is missing: the
  installer says so and opens Microsoft's download page.
- A log of each run is in %LOCALAPPDATA%\MAATS\logs.

Not for navigation. More at https://github.com/PastFumbler/MAATS
