# Cull

Cull the noise. Keep the signal: paste a transcript, get the 20% that matters — key factors, takeaways, flashcards.

## Files

| File | Role |
| --- | --- |
| `index.html` | Cull page (input, results, library, account) |
| `brain.html` | Brain page (topic map, spaced repetition, ask your library) |
| `styles.css` | Shared styles for both pages |
| `app.js` | Shared core: AI client, storage, cloud sync, semantic search |
| `distil.js` | Cull page logic |
| `brain.js` | Brain page logic |
| `api/ai.js` | Vercel function that calls NVIDIA's API |
| `vercel.json` | Function timeout (60s) |
| `icons/` | Brand icon set: favicon, apple-touch-icon, PWA icons (192/512 + maskable) |
| `manifest.webmanifest` | PWA manifest (app name, theme, home-screen icons) |

Keep this exact structure: `ai.js` must sit inside `api/`.

## Tests

No dependencies: Node's built-in runner.

```sh
node --test test/
```

The end-to-end harness serves the real app and runs the real `api/ai.js` handler with NVIDIA mocked at the fetch layer:

```sh
node test-support/e2e-server.js 4173
```

Then open http://localhost:4173/ and paste a transcript. `POST /__fail {"part":"map"}` simulates a failed split part; `POST /__reset` clears it.

## Vercel environment variables

- `NVIDIA_API_KEY` (required)
- `APP_PASSCODE` (recommended: stops strangers using your credits)
- `NVIDIA_MODELS` (optional: comma-separated model IDs to try first)

## Supabase (optional cloud sync)

Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` at the top of `app.js`, then run once in the SQL editor:

```sql
create table if not exists distils (
  id bigint primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  title text,
  data jsonb not null,
  created_at timestamptz default now()
);
alter table distils enable row level security;
create policy "own distils" on distils for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

The anon key is public by design, so row-level security above is what protects the data. Do not skip it.
