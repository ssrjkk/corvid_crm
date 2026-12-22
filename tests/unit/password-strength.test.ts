import { describe, expect, it } from "vitest"
import { passwordStrength } from "@/lib/password-strength"

/**
 * Индикатор силы пароля: границы важны, потому что подсказка «Надёжный»
 * на восьмизначном пароле была бы обещанием, которого пароль не выполняет.
 */
describe("passwordStrength", () => {
  it("пустой и короткий пароль слабые", () => {
    expect(passwordStrength("").label).toBe("Слабый")
    expect(passwordStrength("Ab1!").label).toBe("Слабый")
  })

  it("длина без разнообразия не делает пароль надёжным", () => {
    expect(passwordStrength("12345678").label).toBe("Слабый")
    expect(passwordStrength("aaaaaaaaaaaa").label).toBe("Слабый")
  })

  it("средний: восемь символов, регистр и цифра", () => {
    expect(passwordStrength("Strong12").label).toBe("Средний")
  })

  it("надёжный: длинный, с регистром, цифрой и символом", () => {
    expect(passwordStrength("StrongPass123").label).toBe("Надёжный")
    expect(passwordStrength("TempPass12345!").label).toBe("Надёжный")
  })

  it("score не превышает пяти классов", () => {
    expect(passwordStrength("Abcdefgh1234!").score).toBe(5)
  })
})
