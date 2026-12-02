// Выполняется ДО импортов каждого тестового файла — роутеры и prisma-синглтон
// должны увидеть тестовую БД, а не dev.db.
process.env.DATABASE_URL = "file:./test.db"
process.env.NODE_ENV = "test"
// #186 (волна 5, план §3): у секрета больше нет дефолта — `@/lib/auth` бросает
// при импорте без переменной, а тесты тянут его через `src/server/context.ts`.
// Константа для прогонов: длина ≥32, как требует README, и в проде её быть не
// может. `??=`, чтобы явный env запуска выигрывал и чтобы `auth-secret.test.ts`
// мог сам убрать переменную и проверить падение.
process.env.BETTER_AUTH_SECRET ??= "corvid-test-secret-0123456789-abcdefghijklmnop"
