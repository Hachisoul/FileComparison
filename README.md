# BulkCheck

BulkCheck is a Windows desktop app that compares two folders, two files, or a set of files. Files with the same name are paired up, and for every pair you see whether it is identical or different. Click a file that differs to see the changed lines side by side, with line numbers and the content of each line.

![BulkCheck screenshot](docs/screenshot.png)

## Features

- **Folders or files on each side**:
  - Two folders: files are matched by name (and by subfolder path), ignoring upper/lower case like Windows does.
  - One file on each side: the two files are compared directly, even if their names differ.
  - Several files on each side: files are matched by name.
  - Files against a folder: each file is compared with the same-named file in the folder, and the rest of the folder is ignored.
- **Paste text mode**: switch to **Paste text**, paste or type text into the A and B boxes, and press **Compare** (or Ctrl+Enter) to see the differences side by side. No files needed.
- **Handles 50+ files at once**: the summary list shows how many files are Different, Identical, Missing from one side, or Skipped.
- **File N / total** next to the file name shows where the open file is in the list (as currently filtered); the ‹ › buttons (or ↑ / ↓) open the previous or next file.
- **Side-by-side view** with line numbers, changed lines highlighted and the exact changed characters marked. Use "Changes only" or "Full file", and jump between changes with **Prev / Next** (or the `P` / `N` keys).
- **Supported formats**
  - Any text file: `.txt`, `.csv`, `.json`, `.xml`, `.html`, `.log`, `.ini`, `.sql`, `.md`, source code and so on (UTF-8, UTF-16 and Windows-1252 encodings).
  - **PDF**: compared by the text of each page, or **visually** (see below), **Word** `.docx` (one line per paragraph) and **Excel** `.xlsx` (one line per row, for each sheet).
  - Other files (for example `.zip`, `.exe`, `.doc`, `.xls`) are compared byte for byte and reported as identical or different.
  - **Images and videos are skipped.**
- **Visual PDF check**: click a PDF pair and choose **Visual** to compare how the pages actually look, not just the words. Every page of A and B is drawn like a PDF viewer would and compared pixel by pixel, so moved text, layout, colour, image, logo and font changes are caught too. Changed areas are boxed in red, and the summary lists which pages look different. **Side by side** shows page A next to page B; **Difference** shows one picture with ink only in A in red, ink only in B in green and colour changes in orange. "Changes only" shows just the pages that differ, and **Prev / Next** jumps between them. With **Check PDFs visually** on (the default), the bulk run also checks every PDF pair this way: a PDF whose words match but whose pages look different is listed as **Different** ("Same text, but page 2 looks different"), and the CSV export includes it. Turn the option off for faster runs on big PDFs. (The command-line tool still compares PDF text only.)
- **Binary PDF check**: choose **Binary** on a PDF pair to compare the raw bytes. It shows both file sizes and SHA-256 hashes, whether the files are byte-for-byte the same, how many bytes differ and in how many places, and a hex view (with the readable characters) of each place, differing bytes highlighted. **Prev / Next** jumps between places. Bytes are compared position by position, so a PDF that was only saved again usually differs here even when Text and Visual show no change.
- **Options**: include subfolders, ignore whitespace, ignore upper/lower case, check PDFs visually, and **Remove blank header line**. When that last option is on, blank lines at the top of a file are left out of the comparison (line numbers still match the file), and in Excel files blank rows above a sheet's first row with data are removed, so rows are numbered from that row. Windows (CRLF) and Unix (LF) line endings are always treated as the same.
- **Find in page** (`Ctrl+F`): highlights every match in the file list and the side-by-side view. Press `Enter` / `F3` for the next match, `Shift+Enter` / `Shift+F3` for the previous one, and `Esc` to close. **Aa** turns on Match case. Matches in unchanged lines that are folded away are counted as "+N in hidden lines"; switch to **Full file** to see them.
- **Export CSV**: one row per changed line (file, change type, line in A, content in A, line in B, content in B). Opens directly in Excel.

## Install

Download one of these from the latest build:

- `BulkCheck-Setup-1.4.0.exe`: a normal installer with Start menu and desktop shortcuts.
- `BulkCheck-Portable-1.4.0.exe`: runs without installing, for example from a USB stick.

Works on Windows 10 and Windows 11 (64-bit). The app is not code-signed, so Windows SmartScreen may show "Windows protected your PC" the first time. Click **More info**, then **Run anyway**.

## Use

1. For side A and side B, click **Folder…** or **Files…** (or drag a folder or files onto each box).
2. Click **Compare** (or press `F5`).
3. Click any file in the list to see its differences. Use the chips at the top of the list to filter, or type in the filter box.
4. Click **Export CSV** to save a report.

## Command-line version

If your PC doesn't allow running the app, use the PowerShell script in [`cli/`](cli/README.md). It needs nothing installed:

```bat
cli\bulkcheck.cmd "C:\Release 2.3" "C:\Release 2.4" -Html report.html
```

## Develop

Requires Node.js 22.

```bash
npm install
npm start          # run the app
npm test           # run the tests
npm run dist:win   # build the installer and portable exe into dist/
```

Building the Windows installer on Linux needs Wine (64-bit and 32-bit). The GitHub Actions workflow in `.github/workflows/build.yml` builds both `.exe` files on Windows for every push and pull request and attaches them to the run as an artifact.

### Layout

- `src/core/`: comparison engine (file matching, text extraction, line diff, CSV). Has no Electron dependencies and is covered by `test/`.
- `src/main/`: Electron main process and preload bridge.
- `src/renderer/`: the app window (plain HTML, CSS and JavaScript).
