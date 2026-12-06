<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

# Project Context

ASPM Application Security Posture Management
A plataforma interna que unifica SAST, DAST e SCA, prioriza achados e acelera a resposta do time de segurança.

## Tech Stack

- Framework: Next.js (App Router)
- Language: TypeScript (strict mode)
- Styling: Tailwind CSS + shadcn/ui
- Validation: Zod

## Commands

- Dev: `npm run dev`
- Build & Typecheck: `npm run build`
- Lint: `npm run lint`

## Next.js Conventions

- **Server-First:** Default to React Server Components (RSC). Only use `'use client'` for interactivity, state, or browser APIs, pushing client boundaries down to leaf components.
- **Async Request APIs:** Always `await` `params`, `searchParams`, `cookies()`, and `headers()` (Next.js 15+ standard).
- **Data & Mutations:** Fetch data directly in Server Components. Handle mutations via `'use server'` Server Actions; always validate inputs with Zod and return typed `{ success, data, error }` objects.
- **Routing & Assets:** Use `loading.tsx` and `error.tsx` for route states. Always use `next/image`, `next/link`, and `next/font`.
- **Code Style:** Prefer small, modular files. Never leave unused imports or `any` types. Run lint/typecheck after major edits and use internal components, reuse code.

<!-- END:nextjs-agent-rules -->
