/**
 * Грубая оценка силы пароля для подсказки в UI.
 *
 * Это не проверка политики (её решает сервер, `passwordProblem`) и не оценка
 * энтропии: цель — честно показать пользователю, что «12345678» слабый,
 * а длинный пароль с разными классами символов — надёжный. Правила простые
 * и детерминированные, чтобы их можно было проверить тестом.
 */
export type PasswordStrength = { score: number; label: "Слабый" | "Средний" | "Надёжный" }

export function passwordStrength(password: string): PasswordStrength {
  let score = 0
  if (password.length >= 8) score++
  if (password.length >= 12) score++
  if (/[a-zа-яё]/.test(password) && /[A-ZА-ЯЁ]/.test(password)) score++
  if (/\d/.test(password)) score++
  if (/[^\p{L}\p{N}]/u.test(password)) score++
  // Длина — ворота: четыре разных класса символов на четырёх знаках
  // не делают пароль средним.
  if (password.length < 8) return { score, label: "Слабый" }
  if (score <= 2) return { score, label: "Слабый" }
  if (score === 3) return { score, label: "Средний" }
  return { score, label: "Надёжный" }
}
