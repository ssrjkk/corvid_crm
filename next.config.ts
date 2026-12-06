import type { NextConfig } from "next";

// CSP без nonce — по официальному гайду Next 16 (content-security-policy.md):
// nonce-вариант требует динамического рендера ВСЕХ страниц и НЕСОВМЕСТИМ
// с Cache Components/PPR (у нас статика + partial prerender).
// Experimental SRI добавляет integrity-хеши вместо nonce, сохраняя статику.
const isDev = process.env.NODE_ENV === "development";

// Строка и алгоритм — экспорт, а не локальная переменная: живой заголовок сверяет
// с ней e2e (`e2e/crm.spec.ts`), формулировку README — `tests/unit/docs-counters.test.ts`.
// Три копии одного контракта расходились молча, поэтому источник один.
export const CSP_HEADER = [
  "default-src 'self'",
  // Замер финального дерева (01.12.2026, `next start`, HTML в
  // `.evidence/corvid-ui/178-dash_dashboard.html` и `178-body_.html`): inline-скриптов
  // 16 на /dashboard и 19 на /. Это гидрация Next — без nonce их разрешает только
  // 'unsafe-inline' (документированный fallback гайда для статических/PPR-приложений).
  // React экранирует вывод, `dangerouslySetInnerHTML` в src нет — inline-XSS
  // поверхность минимальна, но утверждать «script-src self» в README было неверно.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  // 'unsafe-inline' для стилей: recharts/sonner ставят style-атрибуты (низкий риск)
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // Без upgrade-insecure-requests: CRM ставят и на HTTP (localhost, LAN).
  // Директива превращала prefetch «/dashboard» в https://localhost:3000/dashboard
  // и браузер падал с ERR_SSL_PROTOCOL_ERROR. С 'self' в default-src
  // посторонние http-ресурсы и так запрещены.
].join("; ");

// Замер того же дерева: из 21 тега `<script src>` на /dashboard integrity носят 6,
// из 15 на / — тоже 6; у стилей integrity нет ни у одного. SRI здесь — защита
// цепочки поставки, а не граница выполнения: все чанки идут с того же origin,
// который уже разрешён `script-src 'self'`.
export const SRI_ALGORITHM = "sha256" as const;

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    sri: {
      algorithm: SRI_ALGORITHM,
    },
  },
  // Заголовки безопасности: clickjacking, MIME-sniffing, утечка referer,
  // лишние браузерные API, XSS-инъекция скриптов.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "Content-Security-Policy", value: CSP_HEADER },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
