import https from 'node:https'

/**
 * Proxy Serverless de respaldo en el mismo dominio (/api/backend?endpoint=...)
 * hacia el servidor Backend oficial (https://157.245.161.37/api).
 *
 * Evita errores "Failed to fetch" provocados por Brave Shields, bloqueadores
 * de peticiones a IPs crudas o dispositivos que aún no confían en el certificado
 * Let's Encrypt YE1 (ISRG Root X2) para direcciones IP.
 */

const TARGET_HOST = '157.245.161.37'
const TARGET_PORT = 443

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') {
      resolve(null)
      return
    }
    if (typeof req.body === 'string') {
      resolve(Buffer.from(req.body, 'utf8'))
      return
    }
    if (Buffer.isBuffer(req.body)) {
      resolve(req.body)
      return
    }
    if (req.body && typeof req.body === 'object') {
      resolve(Buffer.from(JSON.stringify(req.body), 'utf8'))
      return
    }
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on('end', () => resolve(chunks.length > 0 ? Buffer.concat(chunks) : null))
    req.on('error', reject)
  })
}

export default async function backendProxyHandler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204
    res.end()
    return
  }

  try {
    const parsedUrl = new URL(req.url || '/', 'http://localhost')
    const rawEndpoint = parsedUrl.searchParams.get('endpoint') || '/subforums'
    const safeEndpoint = rawEndpoint.startsWith('/') ? rawEndpoint : `/${rawEndpoint}`
    const targetPath = `/api${safeEndpoint}`

    const bodyBuffer = await readRequestBody(req)

    const headers = {
      Accept: 'application/json',
      'User-Agent': 'LCCChanVercelProxy/1.0',
    }
    if (bodyBuffer && bodyBuffer.length > 0) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = String(bodyBuffer.length)
    }

    const upstream = await new Promise((resolve, reject) => {
      const request = https.request(
        {
          hostname: TARGET_HOST,
          port: TARGET_PORT,
          path: targetPath,
          method: req.method || 'GET',
          headers,
          rejectUnauthorized: false,
          timeout: 9500,
        },
        (response) => {
          const resChunks = []
          response.on('data', (d) => resChunks.push(d))
          response.on('end', () => {
            resolve({
              statusCode: response.statusCode || 200,
              contentType: response.headers['content-type'] || 'application/json; charset=utf-8',
              body: Buffer.concat(resChunks),
            })
          })
        },
      )

      request.on('timeout', () => {
        request.destroy(new Error('Tiempo de espera agotado conectando al servidor Backend.'))
      })
      request.on('error', reject)

      if (bodyBuffer && bodyBuffer.length > 0) {
        request.write(bodyBuffer)
      }
      request.end()
    })

    res.statusCode = upstream.statusCode
    res.setHeader('Cache-Control', 'no-store')
    if (upstream.statusCode === 204) {
      res.end()
      return
    }
    res.setHeader('Content-Type', upstream.contentType)
    res.end(upstream.body)
  } catch (err) {
    res.statusCode = 502
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(
      JSON.stringify({
        error: {
          code: 'BACKEND_UNREACHABLE',
          message:
            err.message || 'No se pudo conectar con el servidor Backend (157.245.161.37).',
          details: [],
        },
      }),
    )
  }
}
