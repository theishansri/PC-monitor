# PC Resource Watch

A Windows system-tray app that samples process CPU time and working memory every three seconds.

- A process group is flagged for CPU use of at least 15% of total CPU capacity sustained for about 15 seconds.
- A process group is flagged for working memory of at least 1 GB or 10% of installed RAM, whichever is greater.
- CPU and memory are indicators of resource pressure, not proof that an app is the sole cause of a slowdown.
- Closing the window keeps the app monitoring from the system tray. Choose **Quit** in the tray menu to stop it.
- Launch at sign-in is off by default and can be enabled in the installed app.
- Safe cleanup scans only files older than 7 days in the current user's Temp folder. It previews the count and size, asks for confirmation, and skips changed, locked, or inaccessible files. Browser caches, Downloads, Windows system files, and folders themselves are not cleaned.
- For slow startup, use **Open Startup Apps settings** and disable only apps you recognize and do not need at sign-in. Keep security tools and hardware drivers enabled.

## Run from source

```powershell
npm install
npm start
```

Run the focused cleanup safety tests:

```powershell
npm test
```

## Build the Windows installer

```powershell
npm run dist
```

The installer is written to `release`.
