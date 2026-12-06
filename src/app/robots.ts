import type { MetadataRoute } from "next"

/**
 * robots.txt (V30 «Визитка»): открытая лендинг-страница индексируется,
 * приватная зона (за 307-редиректом на вход) и API — нет.
 *
 * Список держится синхронно с диском гейтом `tests/unit/robots-routes.test.ts`:
 * `/leads` уже однажды выпадал отсюда — ровно тот же класс дрейфа, из-за которого
 * приватная страница заявок однажды осталась и в границе маршрутов. Разница
 * тяжёлая: редирект гостя защищает данные только пока работает middleware, а
 * закрытый от индексации адрес не отдаёт ссылку на них поисковику и чужим
 * превью-ботам, если защита сменится или страница станет публичной по ошибке.
 */
const disallow = [
  "/dashboard",
  "/deals",
  "/pipeline",
  "/invoices",
  "/contacts",
  "/companies",
  "/leads",
  "/activities",
  "/tasks",
  "/calendar",
  "/projects",
  "/settings",
  "/sign-in",
  "/sign-up",
  "/api",
]

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow }],
  }
}
