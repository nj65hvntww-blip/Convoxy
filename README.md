# CONVOXY

CONVOXY is a Discord-inspired communication app starter: a grey/black static HTML frontend for GitHub Pages, with Supabase Auth, Postgres, Storage and Realtime for usernames, friends, saved direct messages, avatar uploads and one-to-one voice-call signalling.

## Files

- `index.html`, `styles.css`, `app.js` — browser app.
- `config.js` — public Supabase URL and publishable key placeholders.
- `supabase-schema.sql` — database schema, storage bucket, grants and RLS policies.
- `CONVOXY.bat` — Windows WPF/WebView2 desktop launcher (the original unrelated attach/execute behavior from the supplied BAT was not retained).
- `site-url.txt` — exact GitHub Pages URL used by the desktop launcher.

## Supabase setup

1. Create a Supabase project.
2. In the Supabase SQL Editor, run the complete `supabase-schema.sql` file.
3. In Authentication settings, enable Email/Password and turn off email confirmation. CONVOXY exposes only username/password: it maps each username to a reserved `@login.convoxy.invalid` address. That address cannot receive password-reset email, so password recovery is not available in this starter.
4. In Realtime settings, disable public access. Private Realtime channels are used for voice-call signalling.
5. Copy the Project URL and the `sb_publishable_...` key (never the `service_role` or secret key) into `config.js`:

```js
window.CONVOXY_CONFIG = {
  SUPABASE_URL: "https://YOUR-PROJECT-REF.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "YOUR_SUPABASE_PUBLISHABLE_KEY"
};
```

6. Add the GitHub Pages URL to Supabase Auth's allowed redirect/site URL configuration if required by the project settings.

## GitHub Pages deploy

The repository includes a GitHub Actions Pages workflow. In GitHub, open **Settings → Pages**, select **GitHub Actions** as the build and deployment source, and save. Each push to `main` then publishes the static site. The expected site URL is:

`https://nj65hvntww-blip.github.io/Convoxy/`

## Windows launcher

Keep `CONVOXY.bat` and `site-url.txt` together. The BAT opens the Pages URL in a WPF window using Microsoft Edge WebView2, persists its browser data under the current Windows user's Local AppData, and grants microphone permission only to the configured site host. It requires the Microsoft Edge WebView2 Runtime and Windows microphone privacy access. It cannot override Windows privacy settings.

## Current limitations and privacy

- No IP address or device fingerprint is used for app login.
- Supabase Auth handles passwords; app tables do not store plaintext passwords.
- Messages are stored in Supabase Postgres and access is restricted by RLS to their two participants.
- Avatars are converted/resized in-browser to WebP and compressed below 24,000,000 bytes before upload; bucket limit is 25,000,000 bytes.
- Voice calls use browser WebRTC and public STUN servers. WebRTC exchanges network candidates needed to connect, so the remote caller/STUN service may learn network-address information. A TURN relay is not configured; voice may fail on restrictive networks.
- This starter has one-to-one DMs and calls, not servers, channels, group calls, video calls, screen sharing, or password recovery.
