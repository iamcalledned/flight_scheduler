# Flight Schedule Matcher (Chrome Extension)

This extension scans the Horizon Aviation schedule page and finds overlapping availability between selected aircraft and instructors.

It opens a results window with matching time windows and supports CSV download.

## What It Does

- Uses your active logged-in session on `https://ha.kal-soft.com/`.
- Scans the selected date range (default: 56 days starting tomorrow).
- Checks overlap between your configured aircraft and instructors.
- Applies scheduling constraints and returns matching windows.
- Shows progress in a separate status window while it runs.

## Slot Rules Currently Enforced

- Fixed slot windows only:
  - `8:00 AM - 10:30 AM`
  - `10:30 AM - 1:00 PM`
  - `1:00 PM - 3:30 PM`
  - `3:30 PM - 6:00 PM`
- Hard stop at `6:00 PM` (no windows ending after 6:00 PM).
- Weekday late-start rule through **June 30, 2026**:
  - On non-holiday weekdays, start time must be `3:30 PM` or later.

## Install (Load Unpacked)

1. Download or copy this `ScheduleMatcherExtension` folder to your computer.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top-right).
4. Click **Load unpacked**.
5. Select the `ScheduleMatcherExtension` folder.
6. (Optional) Pin the extension from the Chrome toolbar.

## How To Use

1. Open `https://ha.kal-soft.com/` and log in.
2. Go to the scheduler page.
3. Click the extension icon.
4. Confirm or edit:
   - Location ID
   - Start date and scan days
   - Aircraft list (`Name,ID`, one per line)
   - Instructor list (`Name,ID`, one per line)
5. Click **Run on Schedule Page**.
6. Watch progress in the status window.
7. Review matches in the results window.
8. Click **Download CSV** if needed.

## Buttons In Popup

- **Save**: Saves your current configuration.
- **Reset Defaults**: Restores the default aircraft/instructor list and settings.
- **Run on Schedule Page**: Starts a scan on the active scheduler tab.

## Important Notes

- The active tab must be on `ha.kal-soft.com`, or run will fail.
- Popups must be allowed for the site (status/results windows).
- This extension does not store your login credentials; it relies on your current browser session.

## Troubleshooting

- **Only one instructor appears in popup**
  - Click **Reset Defaults** in the popup, then run again.
- **No results**
  - Confirm aircraft/instructor IDs are correct.
  - Check date range and constraints.
  - Confirm you are on the scheduler site and logged in.
- **Status window opens but no results**
  - Read the status messages for date coverage and parsing notes.
  - Make sure popups are not blocked.

## Update The Extension After Changes

1. Open `chrome://extensions`.
2. Find this extension.
3. Click the **Reload** icon.

