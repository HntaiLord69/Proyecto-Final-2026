/**
 * Vercel Serverless Function (/api/upload) + Middleware local para Vite.
 * Soporta tanto JSON { filename, mimeType, base64 } (evitando cortes de stream
 * HTTP/2 o ERR_UPLOAD_FILE_CHANGED en móviles/navegadores) como cuerpo binario crudo.
 * Sube servidor-a-servidor con doble proveedor redundante (Freeimage CDN + Catbox.moe).
 */

const MAX_BYTES = 4.2 * 1024 * 1024
const FREEIMAGE_PUBLIC_KEY = '6d207e02198a847aa98d0a2a901485a5'

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function parseIncomingUpload(req) {
  const reqContentType = (req.headers['content-type'] || '').toLowerCase()

  // Caso 1: Vercel ya parseó req.body como objeto JSON { filename, mimeType, base64 }
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && !(req.body instanceof Uint8Array)) {
    const { filename = 'imagen.jpg', mimeType = 'image/jpeg', base64 = '' } = req.body
    const cleanBase64 = String(base64).replace(/^data:[^;]+;base64,/, '')
    const buffer = Buffer.from(cleanBase64, 'base64')
    return { buffer, contentType: mimeType, filename }
  }

  // Leer stream o buffer
  let rawBuffer
  if (Buffer.isBuffer(req.body)) {
    rawBuffer = req.body
  } else if (req.body instanceof Uint8Array) {
    rawBuffer = Buffer.from(req.body)
  } else if (typeof req.body === 'string') {
    rawBuffer = Buffer.from(req.body, 'utf8')
  } else {
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > MAX_BYTES * 1.4) {
        const err = new Error('La imagen supera el tamaño permitido para subida directa.')
        err.statusCode = 413
        throw err
      }
      chunks.push(buf)
    }
    rawBuffer = Buffer.concat(chunks)
  }

  // Caso 2: Llegó texto JSON por stream (por ejemplo en Vite middleware local)
  if (reqContentType.includes('application/json')) {
    const parsed = JSON.parse(rawBuffer.toString('utf8'))
    const cleanBase64 = String(parsed.base64 || '').replace(/^data:[^;]+;base64,/, '')
    return {
      buffer: Buffer.from(cleanBase64, 'base64'),
      contentType: parsed.mimeType || 'image/jpeg',
      filename: parsed.filename || 'imagen.jpg',
    }
  }

  // Caso 3: Llegó archivo binario directo
  const rawName = req.headers['x-filename']
    ? decodeURIComponent(String(req.headers['x-filename']))
    : 'imagen.jpg'
  return {
    buffer: rawBuffer,
    contentType: reqContentType.split(';')[0].trim() || 'image/jpeg',
    filename: rawName,
  }
}

async function uploadViaFreeimage(buffer, contentType, filename) {
  const blob = new Blob([buffer], { type: contentType })
  const form = new FormData()
  form.append('source', blob, filename)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4800)

  try {
    const response = await fetch(
      `https://freeimage.host/api/1/upload?key=${FREEIMAGE_PUBLIC_KEY}`,
      {
        method: 'POST',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; LCCChanUploader/1.0)',
        },
        body: form,
        signal: controller.signal,
      },
    )

    const data = await response.json()
    const url = data?.image?.url || data?.image?.display_url
    if (!response.ok || !url || !/^https?:\/\//i.test(url)) {
      throw new Error(`Freeimage HTTP ${response.status}`)
    }
    return url
  } finally {
    clearTimeout(timer)
  }
}

async function uploadViaCatbox(buffer, contentType, filename) {
  const blob = new Blob([buffer], { type: contentType })
  const form = new FormData()
  form.append('reqtype', 'fileupload')
  form.append('fileToUpload', blob, filename)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4500)

  try {
    const response = await fetch('https://catbox.moe/user/api.php', {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; LCCChanUploader/1.0)',
      },
      body: form,
      signal: controller.signal,
    })

    const text = (await response.text()).trim()
    if (!response.ok || !/^https?:\/\//i.test(text)) {
      throw new Error(`Catbox HTTP ${response.status}: ${text.slice(0, 80)}`)
    }
    return text
  } finally {
    clearTimeout(timer)
  }
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204
    res.end()
    return
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Método no permitido. Usa POST.' })
    return
  }

  try {
    const { buffer, contentType, filename } = await parseIncomingUpload(req)
    const safeFilename =
      String(filename || 'imagen.jpg').replace(/[^a-zA-Z0-9._-]/g, '_') || 'imagen.jpg'

    if (!buffer || buffer.length === 0) {
      sendJson(res, 400, { error: 'No se recibió contenido de imagen.' })
      return
    }

    if (buffer.length > MAX_BYTES) {
      sendJson(res, 413, { error: 'La imagen comprimida supera el límite de 4.2 MB.' })
      return
    }

    const errors = []

    try {
      const url = await uploadViaFreeimage(buffer, contentType, safeFilename)
      sendJson(res, 200, { url, provider: 'freeimage' })
      return
    } catch (err1) {
      errors.push(err1.message || 'freeimage error')
    }

    try {
      const url = await uploadViaCatbox(buffer, contentType, safeFilename)
      sendJson(res, 200, { url, provider: 'catbox' })
      return
    } catch (err2) {
      errors.push(err2.message || 'catbox error')
    }

    sendJson(res, 502, {
      error: 'No se pudo subir la imagen a los servidores multimedia.',
      details: errors,
    })
  } catch (err) {
    sendJson(res, err.statusCode || 500, {
      error: err.message || 'Error interno al procesar la imagen.',
    })
  }
}
