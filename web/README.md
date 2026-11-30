# TeamStats web app

Players, coaches and managers use the React and TypeScript client to access Announcements, Games, Practices, Stats and Roster. Supabase provides authentication, team records and permission checks.

## Run locally

From the repository root, with Node.js 22.12 or later:

```sh
npm ci --prefix web --ignore-scripts
npm --prefix web run dev
```

Open the address Vite prints. For a connected development instance, copy [the environment example](.env.example) to `web/.env.local` and set the development project's URL, browser publishable key and enabled sign-in methods. Keep privileged keys out of the frontend.

## Verify a change

```sh
npm --prefix web test
npm --prefix web run build
```

For browser tests, keep the development server running and run `npm --prefix web run test:browser` in a second terminal. Playwright uses an installed Google Chrome. Tests that depend on additional services have separate setup.

## Project references

- [Database migrations](../supabase/migrations/) and [server functions](../supabase/functions/)
