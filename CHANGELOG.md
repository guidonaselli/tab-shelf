# Changelog

## 0.5.2

- Fixed pin recovery after navigation, extension reloads and browser restarts, including Google Calendar day changes and account separation.
- Avoid opening duplicate tabs when a saved pin matches multiple existing tabs.
- The edge panel now closes when the mouse leaves the browser window or the window loses focus.
- Clicking a tab pinned in the browser from another window now focuses its window instead of moving it, so it stays pinned.

## 0.5.0

- Fixed panel transitions and clarified when the extension needs to be reloaded.
- Tabs from all windows now appear in one flat list with a global order for the session. Dragging or `Alt+↑` / `Alt+↓` reorders across windows; the order is rebuilt after a browser restart or extension reload.
- Clicking a row from another window moves the real tab to the current window and activates it; `Shift`+click focuses its source window, including for pins. Before moving a tab, a protected, empty source-window placeholder is created or reused and hidden from the shared list; it survives extension reload and browser session restoration. If the source window becomes empty, use the side panel or open another tab to access Tab Shelf. Navigating the placeholder turns it into a regular tab. Explicit controls move tabs between windows.
- Pins and settings are retained across browser restarts and extension reloads.

## 0.4.0

- Tab titles keep their full width: the pin, move and close buttons now float over the row end on hover or focus.
- Each tab shows its site next to the title, so tabs with the same name can be told apart; duplicates get a dotted underline instead of being dimmed.
- The current tab has an accent bar; new extra narrow panel width (220 px).
- Settings are grouped into Behavior and Appearance, with aligned controls and the opacity value shown.
- Closing the active tab from the edge panel reopens the panel instantly on the tab Chrome moves you to.

## 0.3.1

- Fixed a light flash when the panel opens in dark mode.
- The settings view and window headings adapt to narrow side panels instead of overflowing.

## 0.3.0

- Settings moved to their own view (sliders button next to the search box); new options for the trigger zone size and the open/close speed.
- Turn the edge panel off per site; the panel also stays out of the way in full screen and while the page captures the pointer.
- Close tabs from the panel (`x` button, middle click, `Delete`) and mute tabs that play sound.
- `Shift`+click jumps to a tab's window instead of bringing it; clicking the only tab of another window now jumps instead of closing that window.
- `Alt+Shift+S` toggles the edge panel and focuses the search; `Enter` and arrow keys work in the list.
- Hovering the edge no longer takes keyboard focus from the page.
- The panel closes when search is cleared with the mouse already outside; the panel no longer reinjects on browser updates.
- Requires Chrome 123 (`light-dark()`); disabled in incognito; settings logic shared between the content script and the panel.
- Settings: panel width (narrow to extra wide), opacity (50–100%) and accent color for the edge panel.

- Duplicate tabs are dimmed and can be closed in one click; windows show their tab count and can be collapsed.
- Move a tab to a new window; drag pins to reorder them; compact density; export and import pins and settings as JSON.

## 0.2.0

- Edge panel on the left or right of any page, opened by hovering the edge.
- Clicking a tab from another window brings it to the current one.
- Restyled to match Helium; new transparent icon.
- The panel is injected into already open tabs when the extension is installed or reloaded.
- Fixed: the panel did not close when the mouse left it.
- Fixed: settings failed to load on pages with a strict origin policy (YouTube).

## 0.1.0

- Side panel with tabs from all windows, shared pins, search, drag and drop, English and Spanish.
