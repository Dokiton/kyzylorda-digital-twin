const nf = (digits: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: digits })
const f0 = nf(0)
const f1 = nf(1)
const f2 = nf(2)

export const fmt = (v: number, digits = 0) => (digits === 0 ? f0 : digits === 1 ? f1 : f2).format(v)
export const pct = (v: number) => `${f0.format(v * 100)} %`
