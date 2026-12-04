/**
 * Servicio de subida automática de archivos multimedia arrastrados (Drag & Drop),
 * pegados (Ctrl+V) o seleccionados desde cámara/galería.
 *
 * Convierte la imagen optimizada en memoria a JSON Base64 antes de enviarla a
 * /api/upload para evitar errores "Failed to fetch" causados por cierres de
 * stream HTTP/2 o manejadores de archivo móviles (ERR_UPLOAD_FILE_CHANGED),
 * con reintento automático ante microcortes de red.
 */

const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'image/avif',
  'image/bmp',
]

const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024 // 15 MB para fotos crudas (se comprimen en cliente)
const MAX_UPLOAD_BINARY_BYTES = 2.9 * 1024 * 1024 // < 3.9 MB en JSON Base64 (bajo el límite de 4.5 MB de Vercel)

export function validateImageFile(file) {
  if (!file) {
    return { valid: false, error: 'No se seleccionó ningún archivo.' }
  }
  if (!ALLOWED_MIME_TYPES.includes(file.type) && !file.type.startsWith('image/')) {
    return {
      valid: false,
      error: 'Formato no soportado. Selecciona una imagen (PNG, JPG, WEBP, GIF o SVG).',
    }
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error: 'La imagen supera el límite máximo de 15 MB.',
    }
  }
  if (file.type === 'image/gif' && file.size > MAX_UPLOAD_BINARY_BYTES) {
    return {
      valid: false,
      error: 'Los GIFs animados deben pesar menos de 2.9 MB.',
    }
  }
  return { valid: true }
}

function renderCompressedPass(img, maxDim, outType, quality, originalName) {
  return new Promise((resolve) => {
    let { width, height } = img
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height)
      width = Math.max(1, Math.round(width * ratio))
      height = Math.max(1, Math.round(height * ratio))
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      resolve(null)
      return
    }
    ctx.drawImage(img, 0, 0, width, height)

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          resolve(null)
          return
        }
        const ext = outType === 'image/webp' ? 'webp' : 'jpg'
        const baseName = (originalName || 'imagen').replace(/\.[^.]+$/, '')
        resolve(
          new File([blob], `${baseName}.${ext}`, {
            type: outType,
          }),
        )
      },
      outType,
      quality,
    )
  })
}

async function optimizeImageIfNeeded(file) {
  if (!file || file.type === 'image/gif' || file.type === 'image/svg+xml') {
    return file
  }

  if (file.size < 350 * 1024) {
    return file
  }

  return new Promise((resolve) => {
    const img = new Image()
    const objectUrl = URL.createObjectURL(file)

    img.onload = async () => {
      URL.revokeObjectURL(objectUrl)
      const outType = file.type === 'image/png' ? 'image/webp' : 'image/jpeg'

      const pass1 = await renderCompressedPass(img, 1440, outType, 0.82, file.name)
      if (pass1 && pass1.size <= MAX_UPLOAD_BINARY_BYTES) {
        resolve(pass1.size < file.size ? pass1 : file)
        return
      }

      const pass2 = await renderCompressedPass(img, 1120, 'image/jpeg', 0.72, file.name)
      if (pass2 && pass2.size <= MAX_UPLOAD_BINARY_BYTES) {
        resolve(pass2)
        return
      }

      resolve(pass1 || file)
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(file)
    }

    img.src = objectUrl
  })
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const commaIdx = result.indexOf(',')
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result)
    }
    reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'))
    reader.readAsDataURL(file)
  })
}

async function postUploadJsonWithRetry(bodyJson) {
  let lastError = null

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch('/api/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: bodyJson,
      })

      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }

      if (response.ok && payload?.url && /^https?:\/\//i.test(payload.url)) {
        return payload.url.trim()
      }

      lastError = new Error(
        payload?.error || `Error HTTP ${response.status} al subir la imagen.`,
      )
    } catch (err) {
      lastError = err
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 450))
      }
    }
  }

  if (lastError && /failed to fetch/i.test(String(lastError.message || ''))) {
    throw new Error(
      'No se pudo conectar con /api/upload. Recarga la página con Ctrl+F5 e inténtalo de nuevo.',
    )
  }

  throw lastError || new Error('No se pudo subir la imagen al servidor multimedia.')
}

export async function uploadImageFileToCloud(rawFile) {
  const check = validateImageFile(rawFile)
  if (!check.valid) {
    throw new Error(check.error)
  }

  const file = await optimizeImageIfNeeded(rawFile)

  if (file.size > MAX_UPLOAD_BINARY_BYTES) {
    throw new Error('La imagen es demasiado pesada para subirse (máx. 2.9 MB comprimida).')
  }

  const base64 = await fileToBase64(file)
  const bodyJson = JSON.stringify({
    filename: file.name || 'imagen.jpg',
    mimeType: file.type || 'image/jpeg',
    base64,
  })

  return postUploadJsonWithRetry(bodyJson)
}
