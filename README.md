This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

# Instalar VITEST

```shell
npm install -D vitest @vitejs/plugin-react @testing-library/react @testing-library/jest-dom @testing-library/user-event jsdom @testing-library/dom
```

- vitest – o próprio framework de testes (usa o Vite internamente).

- @vitejs/plugin-react – suporte para transformar JSX/TSX no Vite.

- @testing-library/react – renderiza componentes React para testes.

- @testing-library/jest-dom – matchers extras (ex.: toBeInTheDocument()).

- @testing-library/user-event – simula eventos de usuário de forma realista.

- jsdom – simula um ambiente de navegador para os testes.

- @testing-library/dom – dependência interna do Testing Library (já instalada junto, mas é bom listar).

### Para gerar Coverage

```shell
npm install -D @vitest/coverage-v8
```

### Backup dos volumes
<<<<<<< HEAD

```shell
docker run --rm -v debitboard_mongo_data:/data -v $(pwd):/backup alpine tar czf /backup/mongo-data.tgz -C /data .
```

### backup das realms do Keycloak

docker run --rm \
 --network debit-board_debitboard-network \
 -v "$(pwd)/dumps:/tmp/export" \
 -e KC_DB=postgres \
 -e KC_DB_URL=jdbc:postgresql://debitboard-keycloak-db:5432/keycloak \
 -e KC_DB_USERNAME=keycloak \
 -e KC_DB_PASSWORD=keycloak \
 quay.io/keycloak/keycloak:26.7.2 \
 export \
 --dir /tmp/export \
 --realm debit-board \
 --users realm_file

## Observação:

Uma observação de arquitetura futura, para registrar: quando o import do SonarQube existir, precisará de uma tabela de mapeamento SonarQubeRule → VulnerabilityPattern para não recriar patterns a cada import. Isso é um módulo separado (ex.: SonarQubeRuleMapping) — não é escopo desta rodada, mas o origin no modelo já prepara o terreno.
=======
```shell
docker run --rm -v debitboard_mongo_data:/data -v $(pwd):/backup alpine tar czf /backup/mongo-data.tgz -C /data .
```
>>>>>>> origin/main
