# Synthetic native dashboard browser test

The opt-in browser test starts a temporary local Vite server and a headless Chrome profile, then removes them. All application requests in the page are intercepted and answered with synthetic dashboard and chart data. It does not authenticate against the application or access the real database.

From `voice-dashboard`, run `npm run test:native-dashboard-browser`. On macOS the script uses `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`; set `CHROME_BIN` if Chrome is elsewhere. Alternatively add `--browser-verify` together with `--verify` when running the one-pass migration verifier.

The test opens a native dashboard from the folder, displays a synthetic chart, follows the edit action, and checks that the save uses the native endpoint with the expected version. It then publishes that version, grants and revokes group access, and checks the published entry in the folder. It also opens a saved legacy dashboard and checks that its chart query uses the legacy route. Browser login and access to real sources require separate verification.
