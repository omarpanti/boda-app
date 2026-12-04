import { NextRequest, NextResponse } from 'next/server'

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
])

const MAX_BYTES = 4 * 1024 * 1024 // 4 MB safety limit

export async function POST(request: NextRequest) {
  const isAuth = request.cookies.get('admin_auth')?.value === 'true'
  if (!isAuth) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  try {
    const formData = await request.formData()
    const rawFilename = String(formData.get('filename') || 'reporte.pdf')
    const mimeType = String(formData.get('mimeType') || 'application/pdf')
    const base64 = String(formData.get('base64') || '')

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return NextResponse.json({ error: 'Tipo de archivo no permitido' }, { status: 400 })
    }

    if (!base64) {
      return NextResponse.json({ error: 'Archivo vacío' }, { status: 400 })
    }

    const buffer = Buffer.from(base64, 'base64')
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_BYTES) {
      return NextResponse.json({ error: 'Tamaño de archivo inválido' }, { status: 413 })
    }

    const expectedExt = mimeType === 'application/pdf' ? '.pdf' : '.xlsx'
    let safeFilename = rawFilename.replace(/[^a-zA-Z0-9._-]/g, '_')
    if (!safeFilename.toLowerCase().endsWith(expectedExt)) {
      safeFilename += expectedExt
    }

    // Usamos application/octet-stream + Content-Disposition: attachment + nosniff
    // para que Safari y Brave en iPhone siempre descarguen el archivo en lugar de previsualizarlo.
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodeURIComponent(safeFilename)}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(buffer.byteLength),
        'Cache-Control': 'no-store, max-age=0'
      }
    })
  } catch (err) {
    console.error('Error en descarga de reporte:', err)
    return NextResponse.json({ error: 'Error al generar descarga' }, { status: 500 })
  }
}
