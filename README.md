# StudyDesk — Study Management

A local platform to organise and track your studying.

## Features
- **Subjects** with a colour, description, exam date (countdown) and study-hour goal
- Each subject has three upload sections:
  - **PDFs & Notes**
  - **Old Papers**
  - **Other Materials** (any file type: Word, PowerPoint, images, zips…)
- Drag & drop uploads (up to 500 MB per file), open in browser, download, move between sections, delete, search
- **Study timer** (keeps running across page refreshes) and manual time logging
- **Topics checklist** per subject with progress bar
- **Dashboard**: today / week / total study time, streak, 14-day chart, recent sessions

## Run
Requires only Python 3.9+ (no packages to install).

```
python server.py
```
or double-click `start.bat`. The app opens at http://127.0.0.1:8000.

## Where your data is saved
Everything is stored in the `data/` folder next to `server.py`:
- `data/study.db` — subjects, sessions, topics, file records (SQLite)
- `data/files/<subject-id>/<section>/` — the uploaded files themselves

Back up the `data/` folder to keep your materials safe.

Options: set `STUDY_PORT` to change the port; pass `--no-browser` to skip opening the browser.
