# CONVOXY

CONVOXY is a Discord-inspired communication app starter: a grey/black static HTML frontend for GitHub Pages, with Supabase Auth, Postgres, Storage and Realtime for usernames, friends, saved direct messages, avatar uploads and one-to-one voice-call signalling.

## Files
- `index.html`, `styles.css`, `app.js` — browser app.
- `config.js` — public Supabase URL and publishable key placeholders.
- `supabase-schema.sql` — database schema, storage bucket, grants and RLS policies.
- `CONVOXY.bat` — Windows WPF/WebView2 desktop launcher.
- `site-url.txt` — GitHub Pages URL used by the desktop launcher.
- `.github/workflows/pages.yml` — GitHub Pages deployment workflow.

## Supabase setup
1. Create a Supabase project.
2. Run the entire `supabase-schema.sql` file in the Supabase SQL Editor.
3. In Authentication settings, enable Email/Password and turn off email confirmation. CONVOXY maps the chosen username to a reserved `@login.convoxy.invalid` email. That address cannot receive password-reset email, so password recovery is not available in this starter.
4. In Realtime settings, disable public access. Private Realtime channels are used for voice-call signalling.
5. Copy the Project URL and the `sb_publishable_...` key (never the `service_role` or secret key) into `config.js`.
6. Add the GitHub Pages site URL to Supabase Auth's allowed site/redirect URL configuration if required.

## GitHub Pages
The repository includes a GitHub Actions Pages workflow. In GitHub, open **Settings → Pages**, select **GitHub Actions** as the build and deployment source, and save. Each push to `main` then publishes the site to:

https://nj65hvntww-blip.github.io/Convoxy/

## Windows launcher
Keep `CONVOXY.bat` and `site-url.txt` together. The BAT opens the Pages URL in a WPF window using Microsoft Edge WebView2, persists browser data under the current Windows user's Local AppData, and grants microphone permission only to the configured site host. It requires the Microsoft Edge WebView2 Runtime and Windows microphone privacy access.

## Privacy and limitations
- No IP address or device fingerprint is used for app login.
- Supabase Auth handles passwords; app tables do not store plaintext passwords.
- Direct messages are stored in Supabase Postgres and access is restricted by RLS to their two participants.
- Avatars are converted/resized in-browser to WebP and compressed below 24,000,000 bytes before upload; the Storage bucket limit is 25,000,000 bytes.
- Voice calls use WebRTC and public STUN servers. WebRTC exchanges network candidates needed to connect, so the remote caller/STUN service may learn network-address information. A TURN relay is not configured; voice may fail on restrictive networks.
- This starter has one-to-one DMs and calls, not servers, channels, group calls, video calls, screen sharing, or password recovery.
