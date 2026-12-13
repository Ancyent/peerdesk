# PeerDesk — Manual Test Guide

**Purpose:** Full verification of the platform, from installation to remote control, from the perspective of a new user who has never used PeerDesk before.

**Who runs it:** QA / developer / end user  
**Estimated duration:** 60–90 minutes (with 2 monitors available)  
**Minimum requirements:** A Linux server + a Windows or Linux machine to control + a device for the viewer (browser / Android)

---

## Conventions

- ✅ = expected result — check off after verifying
- ❌ = problem — note the observed behavior
- `[SERVER_IP]` = the IP or domain of your PeerDesk server
- `[PEER_ID]` = the agent's 9-digit ID

---

## Section 1 — Server installation

### 1.1 Fresh install on Linux

```bash
git clone https://github.com/Ancyent/peerdesk.git
cd peerdesk/deploy
docker compose up -d

curl http://[SERVER_IP]/api/health
curl http://[SERVER_IP]/ws/health
```

- ✅ All containers in `Up` or `healthy` state
- ✅ `/api/health` returns `{"status":"ok"}`
- ✅ `/ws/health` returns `{"status":"ok"}`
- ✅ `http://[SERVER_IP]` opens the login page in the browser

---

## Section 2 — Account and authentication

### 2.1 Register a new account

1. Open `http://[SERVER_IP]` in a browser
2. Click **Register**
3. Fill in: Email, Name, Password (min 8 characters, one digit, one uppercase letter)
4. Click **Register**

- ✅ You are redirected to the dashboard automatically
- ✅ A menu on the left lists your machines (**Recent**, **Online**, **All machines**) and, under **Manage**, the other pages
- ✅ Your name and email are at the bottom of the menu

### 2.2 Logout and Login

1. Click your name at the bottom of the menu
2. Click **Log out** → ✅ login page
3. Enter your credentials → ✅ the dashboard reopens; an account with an authenticator app is asked for its code first

### 2.3 Wrong password

1. At login, enter the wrong password
2. ✅ Visible error — you are not authenticated

---

## Section 3 — Downloading clients

### 3.1 Downloads page

1. Click **Download PeerDesk** in the menu on the left
2. ✅ Windows, Linux, macOS and Android at the top; under the one picked, the
   **PeerDesk app** first and **Agent only** (for a machine nobody sits at) below it
3. ✅ The "All releases on GitHub →" link works

### 3.2 Download the binaries

Go to `https://github.com/Ancyent/peerdesk/releases/latest` and download:

| Platform | File |
|---|---|
| Agent Linux | `peerdesk-agent-linux-x86_64-vX.Y.Z` |
| Agent Windows | `peerdesk-agent-windows-x86_64-vX.Y.Z.exe` |
| Viewer Android | `peerdesk-android-vX.Y.Z.apk` |
| Viewer Linux | `peerdesk-viewer-linux-vX.Y.Z-amd64.deb` or `.AppImage` |
| Viewer Windows | `peerdesk-viewer-windows-vX.Y.Z-x64-setup.exe` or `.msi` |

---

## Section 4 — Agent installation and registration

### 4.1 Registration token (recommended method)

1. Click **Download PeerDesk**, pick the system, and find **Agent only**
2. Optionally name the machine and select a company/location
3. Generate the token
4. ✅ A token of the form `XXXX-XXXX` appears with a 24h countdown
5. Copy the command below it

### 4.2 Agent on Linux

```bash
chmod +x peerdesk-agent-linux-x86_64-vX.Y.Z

# With a token:
PEERDESK_TOKEN=XXXX-XXXX \
PEERDESK_SERVER=ws://[SERVER_IP]/ws \
./peerdesk-agent-linux-x86_64-vX.Y.Z

# Or standalone (without a central server):
PEERDESK_PASSWORD=mypassword \
SIGNALING_URL=ws://[SERVER_IP]/ws \
./peerdesk-agent-linux-x86_64-vX.Y.Z
```

- ✅ Log: `PeerDesk agent — peer_id=XXXXXXXXX` — **note the ID!**
- ✅ Log: `Registered with signaling server`
- ✅ The machine appears in the dashboard

### 4.3 Agent on Windows

```powershell
$env:PEERDESK_TOKEN="XXXX-XXXX"
$env:PEERDESK_SERVER="ws://[SERVER_IP]/ws"
.\peerdesk-agent-windows-x86_64-vX.Y.Z.exe
```

- ✅ The console shows the peer_id
- ✅ The machine appears in the dashboard

### 4.4 Approving a machine (if Pending)

1. ✅ Within 20 seconds **Waiting for approval** appears in the menu; click it
2. Click **Approve** on the newly registered machine
3. ✅ It leaves that list and is under **Online**

---

## Section 5 — Connecting and remote control

### 5.1 Connect from the browser

1. Click **Connect** on the online machine in the dashboard
2. ✅ Form with peer_id pre-filled
3. Enter the agent's password
4. Click **Connect**
5. ✅ The remote screen appears within a few seconds
6. ✅ Video is clear, not pixelated or frozen

### 5.2 DTLS security code

- ✅ 6-digit code shown in the viewer or in the agent's log
- ✅ The code changes on every new session

### 5.3 Mouse control

With the cursor over the video:

- Move the mouse → ✅ the cursor moves on the remote (the local cursor disappears)
- Left click → ✅ click registered on the remote
- Right click → ✅ context menu appears on the remote (not in the browser)
- Scroll wheel → ✅ scroll works on the remote

### 5.4 Keyboard control

Click once on the video for focus, then:

- Type letters/digits → ✅ they appear on the remote
- `Ctrl+C` / `Ctrl+V` → ✅ works on the remote
- `Enter`, `Backspace`, `Tab` → ✅ works
- `Alt+F4` (Windows remote) → ✅ closes the active window on the remote

---

## Section 6 — Clipboard (Bidirectional Copy-Paste)

Clipboard sync covers **text only** (up to 1 MB). Images and files on the
clipboard are not synced — use File transfer for files. The host can turn it
off in the desktop app under **Settings → Access → Shared clipboard**; the
viewer then shows no clipboard button.

Text the host had copied *before* you connected is never sent to you; only
what is copied during the session.

### 6.1 Local → Remote

1. Copy some text on your local machine (`Ctrl+C`)
2. Click in the viewer (focus on the remote)
3. `Ctrl+V` into a text field on the remote
4. ✅ The text appears on the remote screen

In the **desktop viewer** this works automatically. In a **browser**:
- Chrome / Edge: the first `Ctrl+V` makes the browser ask to see your
  clipboard — allow it (or click **Clipboard → Allow** in the session
  controls). From then on sync is automatic. The very first paste may still
  paste the remote's old clipboard; press `Ctrl+V` again.
- Firefox / Safari: the browser does not let the page read the clipboard on
  its own. Open **Clipboard** in the session controls, paste your text into
  the box (or click **Send my clipboard**) and press **Send**, then `Ctrl+V`
  on the remote.

### 6.2 Remote → Local

1. On the remote screen, select and copy text (`Ctrl+C`)
2. On your machine, `Ctrl+V` into a text field
3. ✅ The text from the remote appears locally

If the browser refused to write the clipboard (it can require a click first),
the **Clipboard** button shows a yellow dot: click anywhere in the remote
screen, or open the panel and press **Copy here**.

### 6.3 Host notes

- **Windows service install:** sync uses the clipboard of the user signed in
  at the console. It pauses while the lock, sign-in or UAC screen is shown.
- **Linux:** sync uses the X11 clipboard. On a Wayland session it goes
  through XWayland: copies made in X11 apps always sync; copies made in
  native Wayland apps sync only if the compositor shares them with XWayland
  (GNOME and KDE normally do).
- A clipboard larger than 1 MB is not synced; the viewer's Clipboard panel
  says so.

---

## Section 7 — File transfer

### 7.1 Sending a small file (<5 MB)

1. In the session, click **Files** in the bar
2. Choose a file from the local machine
3. ✅ Progress bar appears
4. ✅ The file appears in the remote machine's Downloads folder
5. ✅ It says **Sent** at the end
6. Choose an empty file → ✅ it says there is nothing to send, and the next file still goes

### 7.2 Large file (>20 MB)

1. Send a 20–50 MB file
2. ✅ Transfer completes without errors
3. ✅ The received file's size matches the original

---

## Section 8 — Multi-monitor

> The remote machine must have 2+ monitors connected

### 8.1 Selecting a display

1. Connect to the machine with multiple monitors
2. ✅ Dropdown appears in the top-left corner: `Monitor 1 (1920×1080) ★ ▼`
3. Select **Monitor 2**
4. ✅ The viewer switches to the second monitor within 1-2 seconds
5. Select Monitor 1 again
6. ✅ Returns to the primary monitor

### 8.2 Checking resolution and control

- ✅ The resolutions in the dropdown match reality
- ✅ The primary monitor has the ★ marker
- ✅ The mouse works correctly after switching

---

## Section 9 — Desktop Viewer (Tauri)

### 9.1 Linux

```bash
# .deb:
sudo dpkg -i peerdesk-viewer-linux-vX.Y.Z-amd64.deb

# .AppImage:
chmod +x peerdesk-viewer-linux-vX.Y.Z.AppImage && ./peerdesk-viewer-linux-vX.Y.Z.AppImage
```

- ✅ The app starts with an icon in the system tray
- ✅ Dashboard identical to the browser version
- ✅ Connecting to the agent works
- ✅ Right-click tray → Show / Quit

### 9.2 Windows

1. Run `peerdesk-viewer-windows-vX.Y.Z-x64-setup.exe`
2. Follow the installation wizard
3. ✅ PeerDesk appears in the Start Menu and system tray
4. ✅ Functionality identical to the browser

---

## Section 10 — Android Viewer

### 10.1 Installation

1. Enable **Unknown Sources** (Settings → Security)
2. Install `peerdesk-android-vX.Y.Z.apk`
3. ✅ The app appears in the launcher

### 10.2 First start

1. Open the app → ✅ it asks which server you use
2. **Set the server** → enter `desk.example.com` (the address you open PeerDesk at in a browser) → **Continue**
3. ✅ The sign-in form shows `Server: desk.example.com`; a wrong address says no PeerDesk server answers there
4. Sign in → ✅ your machines, with **Recent**, **Online**, **All machines** and your places above them

### 10.3 Connecting and touch

1. Tap a machine → ✅ a sheet comes up with the password, **Connect** and the machine's details
2. Connect → ✅ the remote screen, the machine's name above it, buttons with labels below it
3. Tap → ✅ a left click exactly there. Touch and hold → ✅ a right click. Drag → ✅ a drag with the left button
4. Move two fingers together → ✅ scrolls. Spread them → ✅ the picture grows; two fingers now move it, and a tap still clicks exactly there
5. **Keyboard** → ✅ typing reaches the remote; above the keyboard a row with Esc, Tab, Ctrl, Alt, Shift, Win, arrows, F1 to F12
6. Tap **Ctrl**, type `a` → ✅ selects all; Ctrl switches itself off after that key
7. Turn the phone sideways → ✅ the buttons move to the side chosen in Settings → Advanced
8. **More** → clipboard, full screen, Ctrl + Alt + Delete, other screens, only watch → ✅ each works

### 10.4 The phone's Back

1. With a menu or dialog open → ✅ Back closes only that
2. In a session → ✅ Back shows the list; the session goes on, under **Open sessions**
3. While connecting → ✅ Back gives up
4. On the list → ✅ Back leaves the app

---

## Section 11 — Organization (Companies / Locations / Groups)

### 11.1 Creating a structure

1. Click **Organization** in the menu (changing it is for administrators)
2. Click **+** → enter `My Company` → Enter
3. ✅ The company appears in the tree on the left
4. Expand the company → **+** → add location `Head Office`
5. Expand the location → **+** → add group `IT Department`
6. ✅ Tree: My Company → Head Office → IT Department

### 11.2 Placing a machine

1. **Download PeerDesk** → **Agent only** → select the IT Department group → make a token
2. Install the agent with the command below it
3. **Organization** → select IT Department
4. ✅ The machine is listed there

---

## Section 12 — API Keys

### 12.1 Create and test

1. Click **API keys** in the menu (administrators only) → create a key named `Test Key`
2. ✅ The generated key appears only once — **copy it!**
3. Test it:
   ```bash
   curl -H "X-API-Key: [KEY]" http://[SERVER_IP]/api/machines
   ```
4. ✅ The list of machines is returned as JSON

### 12.2 Revocation

1. Click **Revoke** on the key
2. ✅ The key disappears from the list
3. Test again → ✅ `401 Unauthorized`

---

## Section 13 — Account settings

### 13.1 Updating the profile

1. Click your name at the bottom of the menu → **My settings** → change the name → **Save**
2. ✅ The new name appears at the bottom of the menu immediately

### 13.2 Changing the password

1. **My settings** → **Change password** → enter the current password + new one
2. ✅ Green confirmation
3. Logout + login with the new password → ✅ works

---

## Section 14 — Branding

1. Click 🎨 → change **Brand Name** (e.g. `MyDesk`)
2. Change **Accent Color** (e.g. `#e11d48`)
3. Upload a PNG/SVG logo
4. **Save**
5. ✅ The title, color, and logo change immediately across the whole interface

---

## Section 15 — Error scenarios

### 15.1 Agent offline

1. Stop the agent (`Ctrl+C`)
2. ✅ The machine goes Offline within ~30 seconds
3. Try Connect → ✅ Clear error "Machine not found"

### 15.2 Wrong password on connect

1. Connect on the online machine → wrong password
2. ✅ Error "Wrong ID or password"

### 15.3 Disconnection during a session

1. You are connected → stop the remote agent
2. ✅ The viewer shows "Remote machine disconnected"
3. ✅ You are returned to the dashboard

### 15.4 Quick reconnect

1. Restart the agent
2. ✅ The machine comes back Online within ~5 seconds
3. ✅ You can reconnect immediately

---

## Section 16 — Host audio

The host can send its sound (everything it plays: video, music, system
sounds) to the viewer. It is **off by default**, for new installs and for
hosts upgraded from an older version. Turn it on in the desktop app under
**Settings → Access → Sound from this PC**, separately for each password
(temporary password and permanent password). On a headless agent, set
`allow_audio` (permanent-password profile) and
`attended_permissions.allow_audio` (temporary-password profile) to `true` in
the agent's settings file and restart the agent.

Audio is only sent in screen sessions, never in terminal-only sessions.

### 16.1 Hearing the host

1. On the host, turn **Audio transmission** on for the profile you connect with
2. Connect from the browser and play something on the host (a video, a song)
3. ✅ The session controls show a speaker button (🔊)
4. ✅ You hear the host's sound, in stereo, with well under a second of delay
5. Click the speaker button
6. ✅ The sound stops and the button shows 🔇; click again and it comes back
7. Repeat from the **desktop viewer**: ✅ the toolbar has the same button and
   behaves the same way

### 16.2 Browser autoplay

Browsers do not let a page start sound before you have clicked or typed on it.

1. Open the session straight from a bookmark or a fresh tab and do not click
2. ✅ If the browser holds the sound, the speaker button shows 🔇 with a
   yellow dot, and its tooltip says the sound is paused until you click
3. Click anywhere in the remote screen (or the button)
4. ✅ The sound starts and the yellow dot goes away

Check this in **Chrome** and **Firefox**.

### 16.3 Permission off

1. On the host, turn **Audio transmission** off for the profile you connect with
2. Reconnect
3. ✅ No speaker button in the session controls, and no sound
4. ✅ The rest of the session (screen, mouse, keyboard, clipboard) works

### 16.4 Host without sound

1. Connect to a host with no audio device, or a Linux server with no
   PulseAudio / PipeWire running, with **Audio transmission** on
2. ✅ The session connects and works normally; there is simply no sound
3. ✅ The agent log has a warning ("host audio unavailable ... continues without audio"), not a crash

### 16.5 Host notes

- **Linux:** the agent records the default output's monitor through
  `parec` (PulseAudio, also provided by PipeWire's `pipewire-pulse`), or
  `pw-record` when `parec` is missing. Install `pulseaudio-utils` (or the
  PipeWire tools) if neither is present. It records the sound of the user
  session the agent runs in.
- **Windows:** the agent records what plays on the default output device
  (WASAPI loopback). Check both a user install and a service install; with
  the service, sound plays while a user is signed in at the console.
- **Mixed versions:** a viewer older than this feature does not ask for
  sound, so the host does not record any; an agent older than this feature
  never announces audio, so the viewer shows no speaker button.

---

## Final report

| Section | Status | Notes |
|---|---|---|
| 1. Server installation | ☐ | |
| 2. Authentication | ☐ | |
| 3. Downloads | ☐ | |
| 4. Agent Linux | ☐ | |
| 4. Agent Windows | ☐ | |
| 5. Remote control (browser) | ☐ | |
| 6. Bidirectional clipboard | ☐ | |
| 7. File transfer | ☐ | |
| 8. Multi-monitor | ☐ | |
| 9. Desktop Viewer Linux | ☐ | |
| 9. Desktop Viewer Windows | ☐ | |
| 10. Android Viewer | ☐ | |
| 11. Org hierarchy | ☐ | |
| 12. API Keys | ☐ | |
| 13. Account settings | ☐ | |
| 14. Branding | ☐ | |
| 15. Error scenarios | ☐ | |
| 16. Host audio | ☐ | |

**Tested by:** _______________  
**Date:** _______________  
**Version:** _______________  
**Issues found:** _______________
