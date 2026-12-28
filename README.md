# Scriptoza

Collection of small utility scripts organized by category. Each category has its own README with requirements and usage.

## Categories

### Video (video/)

- `rename_video_univ.py` - Universal video renaming using robust EXIF tag fallback
- `check_4k.py` - Scans MP4 tree for 4K/non-4K classification
- `check_collisions.py` - Detects basename collisions
- `sort_video_qvr.sh` - Organizes QVR files by date
- `sort_video_sr.sh` - Organizes Screen Recordings by date
- `sort_video_dated.py` - Organizes files starting with YYYYMMDD into date folders
- `sort_dji.py` - Sorts DJI Pocket files into a separate folder
- `find_vbc.py` - Lists videos with or without VBC metadata tags
- `review_large_mp4.py` - Interactively reviews and cleans up N largest MP4 files
- `follow_crop_to_audio.py` - Renders a dynamic crop from identity-path points and fits video speed to an external audio file
- `video_rotation_detector.py` - Detects the rotation needed to display videos upright using an Ollama vision model
- `video_rotation_benchmark.py` - Compares vision models and frame counts for rotation voting on labeled test videos
- `separate_screen_recordings.py` - Moves Android screen recordings out of folders of renamed camera videos using EXIF metadata

### Photo (photo/)

- `rename_photo.py` - Universal photo renaming tool (Sony RAW/JPG, Panasonic JPG)
- `convert_hif_to_jpg.py` - Converts HIF/HEIF files from the current directory into resized JPG files in a `pX` subfolder

### Utils (utils/)

- `statusline.py` - Rich status line for Claude Code with SQLite session logging
- `session_stats.sh` - Session statistics (top sessions, costs, model usage)
- `claude_usage_report.py` - Aggregates JSONL history into per-session/per-day totals
- `organize_by_date.py` - Safe universal organizer that groups files into YYYYMMDD folders from filename dates
- `safe_rename_tt.py` - Safe date-based renamer for TikTok downloads
- `scan_mp4_to_json.py` - Scans MP4 files and outputs metadata as JSON
- `delete-google-chat-messages.js` - Controlled Google Chat message cleanup through a browser CDP session and private match rules
- `musescore_export_mp3_with_tags.py` - Exports MuseScore `.mscz` files to tagged MP3s named from `workTitle`
- `wav_to_mp3.py` - Recursively converts WAV files to high-quality VBR MP3 next to the originals without overwriting or deleting anything
- `srm_cert_renew.py` - Keeps a Let's Encrypt certificate (DNS-01 via Spaceship) current on a Synology SRM router, with a systemd user timer
- `yubikey_touch_sound.py` - Quiet YubiKey touch notifications with a systemd user service
- `install.py` - Installs selected utility scripts into a local bin directory
- `migrate.py` - Small migration helper for local data transformations

### AI (ai/)

- `codex_resume.py` - Monitors visible Codex panes through Herdr, resumes capacity errors, and dismisses the extra-thought wait menu

### GNOME (gnome/)

- `install.sh` - Installs and enables the GNOME Shell extensions below
- `rtorrent-status/` - GNOME top panel indicator for local and remote `rtorrent` states, transfer rates, sorting, anonymization, and multi-server switching
- `agentai-status/` - GNOME top panel indicator for local and remote Herdr Codex, Claude Code, and Antigravity agent states

### niri (niri/)

- `install.sh` - Installs the Noctalia plugins below and adds them to the bar
- `rtorrent-status/` - Noctalia bar widget and panel port of the GNOME rTorrent indicator
- `agentai-status/` - Noctalia bar widget and panel port of the GNOME Herdr agent indicator

### Firefox (firefox-yt/, firefox-gemini-guard/)

- `firefox-yt` - Minimal Firefox toolbar extension and native `yt-dlp` downloader
- `firefox-gemini-guard` - Firefox extension that guards Gemini model and thinking level settings, reverts unexpected changes, and reports drift or limits

## Notes

- Follow each category README for dependencies and usage details.
- VBC (Video Batch Compression) is maintained in a separate repository: https://github.com/hipotures/vbc
