import type { NextRequest } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Промокоды живут в SQLite бота, а сайт — на Vercel со своей базой Turso, так
// что напрямую он их не видит. Спрашиваем у бота по его же публичному адресу
// (тот, что в PUBLIC_BASE_URL на стороне бота).
//
// Ответ нужен только чтобы показать цену. Настоящая проверка всё равно
// произойдёт в боте при выдаче ссылки на оплату — подделать ответ этой ручки
// бесполезно.
const BOT_API_URL = process.env.BOT_API_URL

// Те же правила, что и в promo.py: латиница, цифры, дефис. Отсекаем мусор
// здесь, чтобы не гонять заведомо неверные коды по сети.
const CODE_RE = /^[a-z0-9-]{2,24}$/

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export async function POST(req: NextRequest): Promise<Response> {
  const body = await req.json().catch(() => null)
  if (!body) return json({ ok: false, error: 'bad_request' }, 400)

  const code = String(body.code ?? '').trim().replace(/^#/, '').toLowerCase()
  const plan = String(body.plan ?? '')
  if (!CODE_RE.test(code)) return json({ ok: false, error: 'invalid_promo' })

  // Адрес бота не задан — не притворяемся, что код неверный: отвечаем
  // «не смогли проверить». Промокод всё равно уедет в бота вместе с ссылкой,
  // и человек не потеряет скидку из-за нашей недонастройки.
  if (!BOT_API_URL) return json({ ok: false, error: 'unverified' })

  const url =
    `${BOT_API_URL.replace(/\/+$/, '')}/promo/check` +
    `?code=${encodeURIComponent(code)}&t=${encodeURIComponent(plan)}`

  try {
    const upstream = await fetch(url, {
      cache: 'no-store',
      // Пробрасываем IP посетителя: у бота ограничение на перебор кодов
      // считается по IP, а иначе все запросы придут с одного адреса Vercel
      // и один любопытный посетитель заблокировал бы проверку всем.
      headers: {
        'x-forwarded-for':
          req.headers.get('x-forwarded-for') ??
          req.headers.get('x-real-ip') ??
          '',
      },
      signal: AbortSignal.timeout(5000),
    })
    if (upstream.status === 429) {
      return json({ ok: false, error: 'too_many_requests' }, 429)
    }
    const data = await upstream.json()
    if (!data?.ok) return json({ ok: false, error: 'invalid_promo' })
    return json({ ok: true, code: data.code, prices: data.prices ?? {} })
  } catch {
    // Бот недоступен (перезапуск, сеть). Скидку не отбираем — пусть код
    // применится уже в самом боте.
    return json({ ok: false, error: 'unverified' })
  }
}
