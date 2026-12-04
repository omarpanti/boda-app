'use client'

import { useState, useRef, useEffect } from 'react'
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import * as XLSX from 'xlsx'
import { createTable, updateTable, updateTablePosition, updateTableRotation, assignGuestToTable, deleteTable, createLayoutElement, updateLayoutElementPosition, updateLayoutElementRotation, updateLayoutElementSize, deleteLayoutElement } from './actions'

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)))
  }
  return btoa(binary)
}

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

function triggerDirectDownload(buffer: ArrayBuffer, filename: string, mimeType: string) {
  if (isIOSDevice()) {
    // En iOS (Safari y Brave sobre WebKit), los enlaces blob con `download` suelen fallar o solo abrir vista previa.
    // Enviar un POST real al endpoint que responde con `Content-Disposition: attachment` activa la descarga nativa en iPhone.
    const form = document.createElement('form')
    form.method = 'POST'
    form.action = '/api/download-file'
    form.style.display = 'none'

    const fields: Record<string, string> = {
      filename,
      mimeType,
      base64: arrayBufferToBase64(buffer)
    }
    Object.entries(fields).forEach(([key, val]) => {
      const input = document.createElement('input')
      input.type = 'hidden'
      input.name = key
      input.value = val
      form.appendChild(input)
    })

    document.body.appendChild(form)
    form.submit()
    setTimeout(() => {
      if (form.parentNode) form.parentNode.removeChild(form)
    }, 1500)
    return
  }

  const blob = new Blob([buffer], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.rel = 'noopener noreferrer'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

type Guest = { id: number, name: string, gender: string, tableId: number | null, rsvpStatus: string }
type Table = { id: number, number: number | null, name: string, capacity: number, shape: string, x_position: number, y_position: number, rotation: number, guests: Guest[] }
type LayoutElement = { id: number, type: string, name: string, width: number, height: number, x_position: number, y_position: number, rotation: number }

const SEAT_SIZE = 24
const SEAT_RADIUS = SEAT_SIZE / 2
const SEAT_BORDER_GAP = 7
const SEAT_OFFSET = SEAT_RADIUS + SEAT_BORDER_GAP // 19px desde la orilla de la mesa al centro de la silla
const MIN_SEAT_PITCH = 28 // 24px silla + 4px separación mínima entre sillas
const CORNER_INSET = 8 // Margen para evitar esquinas redondeadas en mesas cuadradas/rectangulares

function getTableGeometry(shape: string, capacity: number, seatedCount = 0): {
  width: number
  height: number
  seatExtent: number
  seats: { x: number; y: number; outwardDeg: number }[]
} {
  const total = Math.max(1, capacity, seatedCount)
  const seats: { x: number; y: number; outwardDeg: number }[] = []
  const seatExtent = SEAT_OFFSET + SEAT_RADIUS + 4 // 35px total fuera de la orilla (incluye respaldo de silla)

  if (shape === 'ROUND') {
    const minRingR = total <= 1 ? 0 : (total * MIN_SEAT_PITCH) / (2 * Math.PI)
    const diameter = Math.max(100, Math.ceil((minRingR - SEAT_OFFSET) * 2))
    const cx = diameter / 2
    const cy = diameter / 2
    const ringR = diameter / 2 + SEAT_OFFSET
    for (let i = 0; i < total; i++) {
      const angle = (i / total) * 2 * Math.PI - Math.PI / 2
      seats.push({
        x: cx + Math.cos(angle) * ringR,
        y: cy + Math.sin(angle) * ringR,
        outwardDeg: (angle * 180) / Math.PI + 90
      })
    }
    return { width: diameter, height: diameter, seatExtent, seats }
  }

  let top = 0
  let bottom = 0
  let left = 0
  let right = 0
  let width = 100
  let height = 100

  if (shape === 'SQUARE') {
    const base = Math.floor(total / 4)
    const rem = total % 4
    top = base + (rem >= 1 ? 1 : 0)
    bottom = base + (rem >= 2 ? 1 : 0)
    right = base + (rem >= 3 ? 1 : 0)
    left = base
    const maxSide = Math.max(top, bottom, left, right)
    const side = Math.max(100, maxSide > 1 ? maxSide * MIN_SEAT_PITCH + CORNER_INSET * 2 : 100)
    width = side
    height = side
  } else {
    // RECTANGULAR (ancho >= alto sin rotar; lados largos reciben más lugares y cabeceras son simétricas)
    if (total === 1) {
      top = 1
    } else if (total === 2) {
      top = 1
      bottom = 1
    } else if (total === 3) {
      top = 2
      bottom = 1
    } else if (total === 4) {
      top = 2
      bottom = 2
    } else if (total === 5) {
      top = 2
      bottom = 2
      right = 1
    } else {
      const shortEnds = total >= 23 ? 3 : total >= 14 ? 2 : 1
      left = shortEnds
      right = shortEnds
      const rem = total - (left + right)
      top = Math.ceil(rem / 2)
      bottom = Math.floor(rem / 2)
    }
    const maxLong = Math.max(top, bottom)
    const maxShort = Math.max(left, right)
    width = Math.max(140, maxLong > 1 ? maxLong * MIN_SEAT_PITCH + CORNER_INSET * 2 : 140)
    height = Math.max(80, maxShort > 1 ? maxShort * MIN_SEAT_PITCH + CORNER_INSET * 2 : 80)
  }

  const placeAlongEdge = (count: number, start: number, end: number) => {
    const coords: number[] = []
    for (let j = 0; j < count; j++) {
      coords.push(start + ((j + 0.5) / count) * (end - start))
    }
    return coords
  }

  // Borde superior (izq -> der) - respaldo mirando hacia arriba (0°)
  for (const x of placeAlongEdge(top, CORNER_INSET, width - CORNER_INSET)) {
    seats.push({ x, y: -SEAT_OFFSET, outwardDeg: 0 })
  }
  // Borde derecho (arriba -> abajo) - respaldo mirando hacia la derecha (90°)
  for (const y of placeAlongEdge(right, CORNER_INSET, height - CORNER_INSET)) {
    seats.push({ x: width + SEAT_OFFSET, y, outwardDeg: 90 })
  }
  // Borde inferior (der -> izq) - respaldo mirando hacia abajo (180°)
  for (const x of placeAlongEdge(bottom, CORNER_INSET, width - CORNER_INSET).reverse()) {
    seats.push({ x, y: height + SEAT_OFFSET, outwardDeg: 180 })
  }
  // Borde izquierdo (abajo -> arriba) - respaldo mirando hacia la izquierda (270°)
  for (const y of placeAlongEdge(left, CORNER_INSET, height - CORNER_INSET).reverse()) {
    seats.push({ x: -SEAT_OFFSET, y, outwardDeg: 270 })
  }

  return { width, height, seatExtent, seats }
}

export default function TablesClient({ initialTables, initialGuests, initialLayout }: { initialTables: Table[], initialGuests: Guest[], initialLayout: LayoutElement[] }) {
  const [newTableNumber, setNewTableNumber] = useState<number | ''>('')
  const [newTableName, setNewTableName] = useState('')
  const [newTableCapacity, setNewTableCapacity] = useState<number | ''>(8)
  const [newTableShape, setNewTableShape] = useState('ROUND')
  const [isLightMode, setIsLightMode] = useState(false)
  
  const [zoom, setZoom] = useState(1)
  const [guestSearch, setGuestSearch] = useState('')
  
  const [selectedItem, setSelectedItem] = useState<{type: 'TABLE'|'LAYOUT', id: number} | null>(null)
  const [positionOverrides, setPositionOverrides] = useState<Record<string, {x: number, y: number, r?: number}>>({})
  
  // Edit Table Modal State
  const [editingTable, setEditingTable] = useState<Table | null>(null)
  const [editTableNumber, setEditTableNumber] = useState<number | ''>('')
  const [editTableName, setEditTableName] = useState('')
  const [editTableCapacity, setEditTableCapacity] = useState<number | ''>(8)
  const [editTableShape, setEditTableShape] = useState('ROUND')
  const [editTableError, setEditTableError] = useState<string | null>(null)
  const [isSavingTable, setIsSavingTable] = useState(false)

  // UI State
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [showAddMenu, setShowAddMenu] = useState(false)
  const [showReportsMenu, setShowReportsMenu] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [hoveredTableInfo, setHoveredTableInfo] = useState<{
    tableId: number
    rect: { left: number; right: number; top: number; bottom: number }
    hoveredGuestId: number | null
  } | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const tableElRefs = useRef<Record<number, HTMLDivElement | null>>({})
  const [isPanning, setIsPanning] = useState(false)
  const [panStart, setPanStart] = useState({ x: 0, y: 0 })

  const showTableHoverCard = (tableId: number, hoveredGuestId: number | null = null) => {
    if (dragRef.current || isPanning || editingTable) return
    const wrapperEl = wrapperRef.current
    const tableEl = tableElRefs.current[tableId]
    if (!wrapperEl || !tableEl) return
    const wr = wrapperEl.getBoundingClientRect()
    const tr = tableEl.getBoundingClientRect()
    setHoveredTableInfo({
      tableId,
      rect: {
        left: tr.left - wr.left,
        right: tr.right - wr.left,
        top: tr.top - wr.top,
        bottom: tr.bottom - wr.top
      },
      hoveredGuestId
    })
  }

  const dragRef = useRef<{
    id: number
    type: 'TABLE' | 'LAYOUT'
    startX: number
    startY: number
    startPosX: number
    startPosY: number
    pointerId: number
  } | null>(null)

  const handleExportMapPDF = (mode: 'download' | 'preview' = 'download') => {
    setShowReportsMenu(false)

    // Buscar los límites reales del mapa (considerando rotación y sillas alrededor de las mesas)
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity

    const getPos = (type: 'TABLE' | 'LAYOUT', id: number, origX: number, origY: number, origW: number, origH: number, origR: number) => {
      const override = positionOverrides[`${type}_${id}`]
      const x = override ? override.x : origX
      const y = override ? override.y : origY
      const r = override && override.r !== undefined ? override.r : origR
      return { x, y, w: origW, h: origH, r }
    }

    type MapElement =
      | { type: 'LAYOUT'; x: number; y: number; w: number; h: number; r: number; data: LayoutElement }
      | { type: 'TABLE'; x: number; y: number; w: number; h: number; r: number; data: Table }

    const layoutToDraw: Extract<MapElement, { type: 'LAYOUT' }>[] = []
    const tablesToDraw: Extract<MapElement, { type: 'TABLE' }>[] = []

    initialLayout.forEach(l => {
      const p = getPos('LAYOUT', l.id, l.x_position, l.y_position, l.width, l.height, l.rotation || 0)
      const isRotated90 = (p.r % 180) !== 0
      const cx = p.x + p.w / 2
      const cy = p.y + p.h / 2
      const effW = isRotated90 ? p.h : p.w
      const effH = isRotated90 ? p.w : p.h
      minX = Math.min(minX, cx - effW / 2)
      minY = Math.min(minY, cy - effH / 2)
      maxX = Math.max(maxX, cx + effW / 2)
      maxY = Math.max(maxY, cy + effH / 2)
      layoutToDraw.push({ ...p, type: 'LAYOUT', data: l })
    })

    initialTables.forEach(t => {
      const geom = getTableGeometry(t.shape, t.capacity, t.guests.length)
      const w = geom.width
      const h = geom.height
      const p = getPos('TABLE', t.id, t.x_position, t.y_position, w, h, t.rotation || 0)
      const isRotated90 = (p.r % 180) !== 0
      const cx = p.x + w / 2
      const cy = p.y + h / 2
      const seatHalo = geom.seatExtent + 4 // Espacio reservado para las sillas alrededor de cada mesa
      const effW = (isRotated90 ? h : w) + seatHalo * 2
      const effH = (isRotated90 ? w : h) + seatHalo * 2
      minX = Math.min(minX, cx - effW / 2)
      minY = Math.min(minY, cy - effH / 2)
      maxX = Math.max(maxX, cx + effW / 2)
      maxY = Math.max(maxY, cy + effH / 2)
      tablesToDraw.push({ ...p, type: 'TABLE', data: t })
    })

    if (layoutToDraw.length === 0 && tablesToDraw.length === 0) {
      alert('No hay elementos para imprimir en el croquis.')
      return
    }

    const padding = 30
    minX -= padding
    minY -= padding
    maxX += padding
    maxY += padding

    const mapWidth = Math.max(100, maxX - minX)
    const mapHeight = Math.max(100, maxY - minY)

    // A4 horizontal: 297 x 210 mm
    const doc = new jsPDF('landscape', 'mm', 'a4')
    const pdfW = 297
    const pdfH = 210
    const todayStr = new Date().toLocaleDateString('es-MX')

    const fitText = (text: string, maxWidth: number, fontSize: number, fontStyle: 'normal' | 'bold' | 'italic' = 'normal') => {
      doc.setFont('helvetica', fontStyle)
      doc.setFontSize(fontSize)
      if (doc.getTextWidth(text) <= maxWidth) return text
      let trimmed = text
      while (trimmed.length > 1 && doc.getTextWidth(`${trimmed}...`) > maxWidth) {
        trimmed = trimmed.slice(0, -1)
      }
      return `${trimmed}...`
    }

    const getTableStatusPalette = (seated: number, capacity: number) => {
      if (seated >= capacity && capacity > 0) {
        return {
          label: 'LLENA',
          fill: [236, 253, 245] as [number, number, number],
          border: [5, 150, 105] as [number, number, number],
          pill: [5, 150, 105] as [number, number, number],
          softText: [6, 95, 70] as [number, number, number]
        }
      }
      if (seated > 0) {
        return {
          label: `${capacity - seated} lib.`,
          fill: [255, 251, 235] as [number, number, number],
          border: [217, 119, 6] as [number, number, number],
          pill: [217, 119, 6] as [number, number, number],
          softText: [146, 64, 14] as [number, number, number]
        }
      }
      return {
        label: 'VACÍA',
        fill: [248, 250, 252] as [number, number, number],
        border: [148, 163, 184] as [number, number, number],
        pill: [100, 116, 139] as [number, number, number],
        softText: [71, 85, 105] as [number, number, number]
      }
    }

    // Estadísticas globales del salón
    const totalTables = initialTables.length
    const totalCapacity = initialTables.reduce((acc, t) => acc + t.capacity, 0)
    const totalSeated = initialTables.reduce((acc, t) => acc + t.guests.length, 0)
    const totalAvailable = Math.max(0, totalCapacity - totalSeated)
    const occupancyPct = totalCapacity > 0 ? Math.round((totalSeated / totalCapacity) * 100) : 0
    const fullTablesCount = initialTables.filter(t => t.guests.length >= t.capacity && t.capacity > 0).length
    const unassignedConfirmed = [...initialGuests]
      .filter(g => g.tableId === null && g.rsvpStatus === 'CONFIRMED')
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))

    // =========================================================================
    // PÁGINA 1: CROQUIS VISUAL INTERACTIVO (IDÉNTICO AL DISEÑO EN MADERA)
    // =========================================================================

    // Fondo completo oscuro elegante (slate-950 #020617) igual que el plano interactivo
    doc.setFillColor(2, 6, 23)
    doc.rect(0, 0, pdfW, pdfH, 'F')

    // Banda superior oscura de encabezado + KPIs
    doc.setFillColor(15, 23, 42)
    doc.setDrawColor(51, 65, 85)
    doc.setLineWidth(0.35)
    doc.roundedRect(8, 5, 281, 16.5, 2.5, 2.5, 'FD')

    // Acento vertical madera/dorado a la izquierda
    doc.setFillColor(180, 118, 62)
    doc.roundedRect(8, 5, 2.5, 16.5, 1.2, 1.2, 'F')

    const kpiW = 28.5
    const kpiGap = 2.2
    const kpiStartX = 289 - 3 - (4 * kpiW + 3 * kpiGap)
    const headerTitleMaxW = kpiStartX - 18

    doc.setTextColor(254, 243, 199)
    doc.text(fitText('BODA MARITERE & OMAR  -  Croquis Interactivo de Mesas', headerTitleMaxW, 12.5, 'bold'), 14, 11.8)

    doc.setTextColor(148, 163, 184)
    doc.text(
      fitText(`Generado el ${todayStr}  |  Haz clic en cualquier mesa del plano para ver sus invitados`, headerTitleMaxW, 7.2, 'normal'),
      14,
      17.6
    )

    // 4 Tarjetas KPI compactas en modo oscuro a la derecha del encabezado
    const kpis: { title: string; value: string; sub: string; bg: [number, number, number]; border: [number, number, number]; accent: [number, number, number] }[] = [
      {
        title: 'MESAS',
        value: `${totalTables}`,
        sub: `${fullTablesCount} llenas`,
        bg: [30, 41, 59],
        border: [71, 85, 105],
        accent: [226, 232, 240]
      },
      {
        title: 'OCUPADOS',
        value: `${totalSeated}/${totalCapacity}`,
        sub: `${occupancyPct}% ocupado`,
        bg: [6, 78, 59],
        border: [16, 185, 129],
        accent: [110, 231, 183]
      },
      {
        title: 'DISPONIBLES',
        value: `${totalAvailable}`,
        sub: 'lugares libres',
        bg: [69, 26, 3],
        border: [217, 119, 6],
        accent: [252, 211, 77]
      },
      {
        title: 'SIN MESA',
        value: `${unassignedConfirmed.length}`,
        sub: unassignedConfirmed.length === 0 ? 'todo asignado' : 'por asignar',
        bg: unassignedConfirmed.length > 0 ? [69, 10, 10] : [6, 78, 59],
        border: unassignedConfirmed.length > 0 ? [225, 29, 72] : [16, 185, 129],
        accent: unassignedConfirmed.length > 0 ? [253, 164, 175] : [110, 231, 183]
      }
    ]

    kpis.forEach((k, idx) => {
      const kx = kpiStartX + idx * (kpiW + kpiGap)
      doc.setFillColor(k.bg[0], k.bg[1], k.bg[2])
      doc.setDrawColor(k.border[0], k.border[1], k.border[2])
      doc.setLineWidth(0.3)
      doc.roundedRect(kx, 7, kpiW, 12.5, 1.8, 1.8, 'FD')

      doc.setFont('helvetica', 'bold')
      doc.setFontSize(5.4)
      doc.setTextColor(148, 163, 184)
      doc.text(k.title, kx + kpiW / 2, 10, { align: 'center' })

      doc.setFontSize(8.8)
      doc.setTextColor(k.accent[0], k.accent[1], k.accent[2])
      doc.text(k.value, kx + kpiW / 2, 14.5, { align: 'center' })

      doc.setFont('helvetica', 'normal')
      doc.setFontSize(5.4)
      doc.setTextColor(203, 213, 225)
      doc.text(k.sub, kx + kpiW / 2, 18, { align: 'center' })
    })

    // Área del plano interactivo en PDF mm
    const frameX = 8
    const frameY = 23.5
    const frameW = 281
    const frameH = 163.5

    const innerMargin = 3.5
    const usableW = frameW - innerMargin * 2
    const usableH = frameH - innerMargin * 2
    const scale = Math.min(usableW / mapWidth, usableH / mapHeight)
    const localOffsetX = innerMargin + (usableW - mapWidth * scale) / 2
    const localOffsetY = innerMargin + (usableH - mapHeight * scale) / 2

    const orderedLayout = [...layoutToDraw].sort((a, b) => {
      const rank = (t: string) => (t === 'ROOM_AREA' ? 0 : 1)
      return rank(a.data.type) - rank(b.data.type)
    })

    // Renderizar el plano en un Canvas de alta resolución (~203 DPI) con textura de madera, sillas con respaldo y estilo oscuro idéntico al editor
    const dpiScale = 8 // 8 px/mm => 2248 x 1308 px (nítido para impresión y ligero para descarga móvil)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(frameW * dpiScale)
    canvas.height = Math.round(frameH * dpiScale)
    const ctx = canvas.getContext('2d')

    const tableLinkRects: { tableId: number; x: number; y: number; w: number; h: number }[] = []

    const drawRoundedRectPath = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
      const radius = Math.min(r, w / 2, h / 2)
      c.beginPath()
      c.moveTo(x + radius, y)
      c.arcTo(x + w, y, x + w, y + h, radius)
      c.arcTo(x + w, y + h, x, y + h, radius)
      c.arcTo(x, y + h, x, y, radius)
      c.arcTo(x, y, x + w, y, radius)
      c.closePath()
    }

    const fitCanvasText = (c: CanvasRenderingContext2D, text: string, maxW: number) => {
      if (c.measureText(text).width <= maxW) return text
      let trimmed = text
      while (trimmed.length > 1 && c.measureText(`${trimmed}...`).width > maxW) {
        trimmed = trimmed.slice(0, -1)
      }
      return `${trimmed}...`
    }

    if (ctx) {
      ctx.scale(dpiScale, dpiScale)

      // 1) Fondo slate-950 completo (evita artefactos en las esquinas al exportar en JPEG) y cuadrícula arquitectónica sutil
      ctx.fillStyle = '#020617'
      ctx.fillRect(0, 0, frameW, frameH)
      drawRoundedRectPath(ctx, 0, 0, frameW, frameH, 2.5)
      ctx.fillStyle = '#020617'
      ctx.fill()
      ctx.save()
      ctx.clip()

      // Resplandores ambientales sutiles como en la página del plano
      const glow1 = ctx.createRadialGradient(frameW * 0.85, frameH * 0.12, 4, frameW * 0.85, frameH * 0.12, 95)
      glow1.addColorStop(0, 'rgba(79, 70, 229, 0.12)')
      glow1.addColorStop(1, 'rgba(2, 6, 23, 0)')
      ctx.fillStyle = glow1
      ctx.fillRect(0, 0, frameW, frameH)

      const glow2 = ctx.createRadialGradient(frameW * 0.15, frameH * 0.88, 4, frameW * 0.15, frameH * 0.88, 95)
      glow2.addColorStop(0, 'rgba(147, 51, 234, 0.1)')
      glow2.addColorStop(1, 'rgba(2, 6, 23, 0)')
      ctx.fillStyle = glow2
      ctx.fillRect(0, 0, frameW, frameH)

      // Cuadrícula sutil de 10mm
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)'
      ctx.lineWidth = 0.2
      for (let gx = 10; gx < frameW; gx += 10) {
        ctx.beginPath()
        ctx.moveTo(gx, 0)
        ctx.lineTo(gx, frameH)
        ctx.stroke()
      }
      for (let gy = 10; gy < frameH; gy += 10) {
        ctx.beginPath()
        ctx.moveTo(0, gy)
        ctx.lineTo(frameW, gy)
        ctx.stroke()
      }

      // 2) Elementos del salón (Salón, Escenario, Pista) idénticos al plano oscuro
      orderedLayout.forEach(el => {
        const l = el.data
        const px = localOffsetX + (el.x - minX) * scale
        const py = localOffsetY + (el.y - minY) * scale
        const pw = el.w * scale
        const ph = el.h * scale
        const isRotated90 = (el.r % 180) !== 0
        const drawW = isRotated90 ? ph : pw
        const drawH = isRotated90 ? pw : ph
        const cx = px + pw / 2
        const cy = py + ph / 2

        ctx.save()
        if (l.type === 'ROOM_AREA') {
          drawRoundedRectPath(ctx, cx - drawW / 2, cy - drawH / 2, drawW, drawH, 3.2)
          ctx.fillStyle = 'rgba(16, 185, 129, 0.05)'
          ctx.fill()
          ctx.setLineDash([2.2, 1.5])
          ctx.strokeStyle = 'rgba(16, 185, 129, 0.42)'
          ctx.lineWidth = 0.55
          ctx.stroke()
          ctx.setLineDash([])

          ctx.font = 'bold 3.2px "Segoe UI", Arial, sans-serif'
          ctx.fillStyle = 'rgba(16, 185, 129, 0.55)'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(fitCanvasText(ctx, l.name.toUpperCase(), Math.max(10, drawW - 6)), cx, cy - drawH / 2 + 4.5)
        } else {
          drawRoundedRectPath(ctx, cx - drawW / 2, cy - drawH / 2, drawW, drawH, 3.0)
          if (l.type === 'DANCE_FLOOR') {
            ctx.fillStyle = 'rgba(99, 102, 241, 0.14)'
            ctx.strokeStyle = 'rgba(99, 102, 241, 0.58)'
          } else {
            ctx.fillStyle = 'rgba(168, 85, 247, 0.14)'
            ctx.strokeStyle = 'rgba(168, 85, 247, 0.58)'
          }
          ctx.lineWidth = 0.48
          ctx.fill()
          ctx.stroke()

          const fontSize = Math.max(2.3, Math.min(3.5, Math.min(drawW, drawH) * 0.24))
          ctx.font = `700 ${fontSize}px "Segoe UI", Arial, sans-serif`
          ctx.fillStyle = l.type === 'DANCE_FLOOR' ? '#818cf8' : '#c084fc'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          const spacedLabel = l.name.toUpperCase().split('').join(' ')
          const chosenLabel = ctx.measureText(spacedLabel).width <= drawW - 3.5 ? spacedLabel : l.name.toUpperCase()
          ctx.fillText(fitCanvasText(ctx, chosenLabel, Math.max(8, drawW - 3.5)), cx, cy)
        }
        ctx.restore()
      })

      // 3) Mesas en madera realista + sillas con respaldo curvo de madera + avatares + etiquetas
      tablesToDraw.forEach(el => {
        const t = el.data
        const px = localOffsetX + (el.x - minX) * scale
        const py = localOffsetY + (el.y - minY) * scale
        const pw = el.w * scale
        const ph = el.h * scale
        const isRotated90 = (el.r % 180) !== 0
        const drawW = isRotated90 ? ph : pw
        const drawH = isRotated90 ? pw : ph
        const cx = px + pw / 2
        const cy = py + ph / 2

        const seatedCount = t.guests.length
        const geom = getTableGeometry(t.shape, t.capacity, seatedCount)
        const isFull = seatedCount >= t.capacity && t.capacity > 0
        const hasGuests = seatedCount > 0

        const rad = ((el.r || 0) * Math.PI) / 180
        const cosR = Math.cos(rad)
        const sinR = Math.sin(rad)

        const seatCoords = geom.seats.map((s, i) => {
          const dx = s.x - geom.width / 2
          const dy = s.y - geom.height / 2
          const rotDx = dx * cosR - dy * sinR
          const rotDy = dx * sinR + dy * cosR
          return {
            x: cx + rotDx * scale,
            y: cy + rotDy * scale,
            outwardDeg: (el.r || 0) + s.outwardDeg,
            guest: t.guests[i]
          }
        })

        let minSeatDist = 999
        if (seatCoords.length > 1) {
          for (let i = 0; i < seatCoords.length; i++) {
            for (let j = i + 1; j < seatCoords.length; j++) {
              const dist = Math.hypot(seatCoords[j].x - seatCoords[i].x, seatCoords[j].y - seatCoords[i].y)
              if (dist < minSeatDist) minSeatDist = dist
            }
          }
        }
        const seatR = Math.max(1.15, Math.min(2.4, minSeatDist * 0.42, (SEAT_RADIUS - 0.3) * scale))

        // 3a) Dibujar cada silla (respaldo curvo de madera + cojín + avatar)
        seatCoords.forEach(s => {
          ctx.save()
          ctx.translate(s.x, s.y)
          const chairRad = (s.outwardDeg * Math.PI) / 180
          ctx.rotate(chairRad)

          // Respaldo curvo en madera mirando hacia afuera de la mesa
          const backW = seatR * 1.65
          const backH = Math.max(0.55, seatR * 0.42)
          const backX = -backW / 2
          const backY = -seatR - backH * 0.65
          ctx.save()
          ctx.shadowColor = 'rgba(0,0,0,0.55)'
          ctx.shadowBlur = 0.6
          drawRoundedRectPath(ctx, backX, backY, backW, backH, backH * 0.85)
          const backGrad = ctx.createLinearGradient(0, backY, 0, backY + backH)
          backGrad.addColorStop(0, '#b37b4b')
          backGrad.addColorStop(1, '#5a3317')
          ctx.fillStyle = backGrad
          ctx.fill()
          ctx.strokeStyle = 'rgba(255, 224, 180, 0.42)'
          ctx.lineWidth = 0.16
          ctx.stroke()
          ctx.restore()

          // Cojín de la silla
          ctx.beginPath()
          ctx.arc(0, 0, seatR, 0, Math.PI * 2)
          if (s.guest) {
            const isMale = s.guest.gender === 'M'
            ctx.save()
            ctx.shadowColor = 'rgba(0,0,0,0.65)'
            ctx.shadowBlur = 0.9
            ctx.fillStyle = isMale ? '#312e81' : '#831843'
            ctx.fill()
            ctx.restore()
            ctx.strokeStyle = isMale ? '#818cf8' : '#f472b6'
            ctx.lineWidth = 0.34
            ctx.stroke()

            // Emoji / avatar derecho dentro de la silla
            ctx.rotate(-chairRad)
            ctx.font = `${Math.max(1.8, seatR * 1.18)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`
            ctx.textAlign = 'center'
            ctx.textBaseline = 'middle'
            ctx.fillText(isMale ? '👨' : '👩', 0, 0.12)
          } else {
            ctx.fillStyle = 'rgba(42, 29, 20, 0.92)'
            ctx.fill()
            ctx.setLineDash([0.7, 0.5])
            ctx.strokeStyle = 'rgba(253, 230, 138, 0.42)'
            ctx.lineWidth = 0.28
            ctx.stroke()
            ctx.setLineDash([])
          }

          ctx.restore()
        })

        // 3b) Superficie realista de la mesa en madera de nogal
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(rad)

        const defineTablePath = (inset = 0) => {
          const tw = Math.max(2, pw - inset * 2)
          const th = Math.max(2, ph - inset * 2)
          if (t.shape === 'ROUND') {
            ctx.beginPath()
            ctx.ellipse(0, 0, tw / 2, th / 2, 0, 0, Math.PI * 2)
          } else {
            drawRoundedRectPath(ctx, -tw / 2, -th / 2, tw, th, Math.max(0.8, 2.5 - inset * 0.4))
          }
        }

        // Sombra proyectada en el piso
        ctx.save()
        ctx.shadowColor = 'rgba(0, 0, 0, 0.72)'
        ctx.shadowBlur = 2.6
        ctx.shadowOffsetY = 0.9
        defineTablePath(0)
        ctx.fillStyle = '#4a2a14'
        ctx.fill()
        ctx.restore()

        // Relleno de madera con veta y brillo cálido
        ctx.save()
        defineTablePath(0)
        ctx.clip()

        const woodGrad = ctx.createLinearGradient(-pw / 2, -ph / 2, pw / 2, ph / 2)
        woodGrad.addColorStop(0, '#966138')
        woodGrad.addColorStop(0.52, '#6d4223')
        woodGrad.addColorStop(1, '#492913')
        ctx.fillStyle = woodGrad
        ctx.fillRect(-pw / 2, -ph / 2, pw, ph)

        // Vetas finas de madera
        const grainStep = Math.max(0.75, pw * 0.045)
        for (let gx = -pw / 2 - 2; gx < pw / 2 + 2; gx += grainStep) {
          ctx.fillStyle = 'rgba(255, 226, 186, 0.055)'
          ctx.fillRect(gx, -ph / 2, grainStep * 0.35, ph)
          ctx.fillStyle = 'rgba(28, 12, 3, 0.17)'
          ctx.fillRect(gx + grainStep * 0.35, -ph / 2, grainStep * 0.65, ph)
        }

        // Iluminación radial cálida superior izquierda
        const sheen = ctx.createRadialGradient(-pw * 0.22, -ph * 0.26, 0.5, -pw * 0.15, -ph * 0.2, Math.max(pw, ph) * 0.72)
        sheen.addColorStop(0, 'rgba(232, 182, 126, 0.34)')
        sheen.addColorStop(1, 'rgba(232, 182, 126, 0)')
        ctx.fillStyle = sheen
        ctx.fillRect(-pw / 2, -ph / 2, pw, ph)

        // Biselado interior (luz arriba / sombra abajo)
        const bevel = ctx.createLinearGradient(0, -ph / 2, 0, ph / 2)
        bevel.addColorStop(0, 'rgba(255, 232, 198, 0.22)')
        bevel.addColorStop(0.15, 'rgba(255, 232, 198, 0)')
        bevel.addColorStop(0.84, 'rgba(15, 6, 1, 0)')
        bevel.addColorStop(1, 'rgba(15, 6, 1, 0.42)')
        ctx.fillStyle = bevel
        ctx.fillRect(-pw / 2, -ph / 2, pw, ph)

        ctx.restore()

        // Borde exterior de madera clara
        defineTablePath(0)
        ctx.strokeStyle = 'rgba(184, 132, 84, 0.88)'
        ctx.lineWidth = 0.38
        ctx.stroke()

        // Filete decorativo interior tallado dorado
        defineTablePath(0.85)
        ctx.strokeStyle = 'rgba(253, 230, 138, 0.28)'
        ctx.lineWidth = 0.2
        ctx.stroke()

        ctx.restore()

        // 3c) Etiqueta central derecha sobre la madera (#N, Nombre y píldora de ocupación con punto)
        const minDim = Math.min(drawW, drawH)
        const innerSafeW = Math.max(6, t.shape === 'ROUND' ? drawW * 0.78 : drawW * 0.86)
        const hasNumber = t.number !== null && t.number !== undefined
        const numFont = Math.max(1.7, Math.min(2.6, minDim * 0.145))
        const nameFont = Math.max(1.7, Math.min(2.5, minDim * 0.14))
        const pillFont = Math.max(1.55, Math.min(2.2, minDim * 0.125))
        const lineSpacing = Math.max(2.6, Math.min(4.2, drawH * 0.24))

        ctx.save()
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'

        if (hasNumber) {
          // Píldora oscura #N
          const numText = `#${t.number}`
          ctx.font = `800 ${numFont}px "Segoe UI", Arial, sans-serif`
          const numPillW = Math.min(innerSafeW, ctx.measureText(numText).width + 2.4)
          const numPillH = numFont * 1.48
          const numPillY = cy - lineSpacing - numPillH / 2
          drawRoundedRectPath(ctx, cx - numPillW / 2, numPillY, numPillW, numPillH, numPillH / 2)
          ctx.fillStyle = 'rgba(0, 0, 0, 0.48)'
          ctx.fill()
          ctx.strokeStyle = 'rgba(253, 230, 138, 0.38)'
          ctx.lineWidth = 0.16
          ctx.stroke()
          ctx.fillStyle = '#fef3c7'
          ctx.fillText(numText, cx, cy - lineSpacing + 0.08)

          // Nombre de mesa en blanco cálido con sombra
          ctx.save()
          ctx.font = `700 ${nameFont}px "Segoe UI", Arial, sans-serif`
          ctx.shadowColor = 'rgba(0, 0, 0, 0.88)'
          ctx.shadowBlur = 0.8
          ctx.shadowOffsetY = 0.25
          ctx.fillStyle = '#fffbeb'
          ctx.fillText(fitCanvasText(ctx, t.name, innerSafeW), cx, cy)
          ctx.restore()
        } else {
          ctx.save()
          ctx.font = `700 ${nameFont + 0.2}px "Segoe UI", Arial, sans-serif`
          ctx.shadowColor = 'rgba(0, 0, 0, 0.88)'
          ctx.shadowBlur = 0.8
          ctx.shadowOffsetY = 0.25
          ctx.fillStyle = '#fffbeb'
          ctx.fillText(fitCanvasText(ctx, t.name, innerSafeW), cx, cy - lineSpacing * 0.5)
          ctx.restore()
        }

        // Píldora de ocupación con punto brillante de estado (verde / ámbar / gris)
        const occText = `${seatedCount}/${t.capacity}`
        ctx.font = `700 ${pillFont}px "Segoe UI", Arial, sans-serif`
        const dotR = Math.max(0.45, pillFont * 0.24)
        const occTextW = ctx.measureText(occText).width
        const occPillW = Math.min(innerSafeW, occTextW + dotR * 2 + 3.2)
        const occPillH = pillFont * 1.5
        const occPillY = cy + lineSpacing - occPillH / 2 + 0.15

        drawRoundedRectPath(ctx, cx - occPillW / 2, occPillY, occPillW, occPillH, occPillH / 2)
        ctx.fillStyle = isFull
          ? 'rgba(6, 78, 59, 0.84)'
          : hasGuests
            ? 'rgba(69, 26, 3, 0.84)'
            : 'rgba(0, 0, 0, 0.52)'
        ctx.fill()
        ctx.strokeStyle = isFull
          ? 'rgba(52, 211, 153, 0.48)'
          : hasGuests
            ? 'rgba(251, 191, 36, 0.48)'
            : 'rgba(255, 255, 255, 0.24)'
        ctx.lineWidth = 0.16
        ctx.stroke()

        // Punto de estado a la izquierda del texto
        const contentTotalW = dotR * 2 + 0.9 + occTextW
        const dotCx = cx - contentTotalW / 2 + dotR
        ctx.beginPath()
        ctx.arc(dotCx, occPillY + occPillH / 2, dotR, 0, Math.PI * 2)
        ctx.fillStyle = isFull ? '#34d399' : hasGuests ? '#fbbf24' : '#a8a29e'
        ctx.fill()

        ctx.fillStyle = isFull ? '#a7f3d0' : hasGuests ? '#fde68a' : '#d6d3d1'
        ctx.textAlign = 'left'
        ctx.fillText(occText, dotCx + dotR + 0.9, occPillY + occPillH / 2 + 0.08)
        ctx.restore()

        // Registrar caja clicable en coordenadas reales del PDF (frameX + localX, frameY + localY)
        const linkPad = seatR + 1.8
        tableLinkRects.push({
          tableId: t.id,
          x: frameX + cx - drawW / 2 - linkPad,
          y: frameY + cy - drawH / 2 - linkPad,
          w: drawW + linkPad * 2,
          h: drawH + linkPad * 2
        })
      })

      ctx.restore()

      // Borde sutil del marco del plano
      drawRoundedRectPath(ctx, 0.15, 0.15, frameW - 0.3, frameH - 0.3, 2.5)
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.9)'
      ctx.lineWidth = 0.35
      ctx.stroke()

      const mapImageData = canvas.toDataURL('image/jpeg', 0.9)
      doc.addImage(mapImageData, 'JPEG', frameX, frameY, frameW, frameH, undefined, 'FAST')
    }

    // Banda inferior oscura de Simbología (Leyenda)
    doc.setFillColor(15, 23, 42)
    doc.setDrawColor(51, 65, 85)
    doc.setLineWidth(0.3)
    doc.roundedRect(8, 189.5, 281, 14, 2.2, 2.2, 'FD')

    const legY = 196.5
    let lx = 13

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(7)
    doc.setTextColor(253, 230, 138)
    doc.text('SIMBOLOGÍA:', lx, legY, { baseline: 'middle' })
    lx += 21

    const drawLegendPill = (dotColor: [number, number, number], label: string) => {
      doc.setFillColor(dotColor[0], dotColor[1], dotColor[2])
      doc.ellipse(lx + 1.6, legY, 1.5, 1.5, 'F')
      lx += 4.5
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(7)
      doc.setTextColor(226, 232, 240)
      doc.text(label, lx, legY, { baseline: 'middle' })
      lx += doc.getTextWidth(label) + 6.5
    }

    drawLegendPill([52, 211, 153], 'Mesa Llena')
    drawLegendPill([251, 191, 36], 'Con lugares libres')
    drawLegendPill([148, 163, 184], 'Mesa Vacía')

    // Separador vertical en leyenda
    doc.setDrawColor(71, 85, 105)
    doc.setLineWidth(0.3)
    doc.line(lx - 1.5, legY - 3.5, lx - 1.5, legY + 3.5)
    lx += 3.5

    const drawLegendSeat = (mode: 'M' | 'F' | 'EMPTY', label: string) => {
      if (mode === 'M') {
        doc.setFillColor(49, 46, 129)
        doc.setDrawColor(129, 140, 248)
        doc.setLineWidth(0.35)
        doc.ellipse(lx + 2, legY, 2.1, 2.1, 'FD')
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(4.8)
        doc.setTextColor(255, 255, 255)
        doc.text('H', lx + 2, legY + 0.15, { align: 'center', baseline: 'middle' })
      } else if (mode === 'F') {
        doc.setFillColor(131, 24, 67)
        doc.setDrawColor(244, 114, 182)
        doc.setLineWidth(0.35)
        doc.ellipse(lx + 2, legY, 2.1, 2.1, 'FD')
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(4.8)
        doc.setTextColor(255, 255, 255)
        doc.text('M', lx + 2, legY + 0.15, { align: 'center', baseline: 'middle' })
      } else {
        doc.setFillColor(42, 29, 20)
        doc.setDrawColor(214, 180, 120)
        doc.setLineWidth(0.35)
        doc.setLineDashPattern([0.9, 0.6], 0)
        doc.ellipse(lx + 2, legY, 2.1, 2.1, 'FD')
        doc.setLineDashPattern([], 0)
      }
      lx += 5.8
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(7)
      doc.setTextColor(226, 232, 240)
      doc.text(label, lx, legY, { baseline: 'middle' })
      lx += doc.getTextWidth(label) + 6.5
    }

    drawLegendSeat('M', 'Ocupado (Hombre)')
    drawLegendSeat('F', 'Ocupado (Mujer)')
    drawLegendSeat('EMPTY', 'Lugar disponible')

    // =========================================================================
    // PÁGINAS 2+: DIRECTORIO INTERACTIVO DE MESAS E INVITADOS (3 COLUMNAS)
    // =========================================================================
    const sortedTables = [...initialTables].sort((a, b) => {
      const aHasNum = a.number !== null && a.number !== undefined
      const bHasNum = b.number !== null && b.number !== undefined
      if (aHasNum && bHasNum) return (a.number as number) - (b.number as number)
      if (aHasNum) return -1
      if (bHasNum) return 1
      return a.name.localeCompare(b.name, 'es')
    })

    const tablePageMap: Record<number, number> = {}

    if (sortedTables.length > 0 || unassignedConfirmed.length > 0) {
      const drawDetailPageHeader = () => {
        doc.setFillColor(248, 245, 252)
        doc.setDrawColor(216, 205, 228)
        doc.setLineWidth(0.35)
        doc.roundedRect(10, 6, 277, 14, 2.5, 2.5, 'FD')

        doc.setFillColor(116, 69, 112)
        doc.roundedRect(10, 6, 2.5, 14, 1.2, 1.2, 'F')

        doc.setFont('helvetica', 'bold')
        doc.setFontSize(12)
        doc.setTextColor(116, 69, 112)
        doc.text('M & O  -  Detalle de Lugares Ocupados y Disponibles por Mesa', 16, 12.2)

        doc.setFont('helvetica', 'normal')
        doc.setFontSize(7.5)
        doc.setTextColor(100, 116, 139)
        doc.text(`Total ocupados: ${totalSeated} / ${totalCapacity} (${occupancyPct}%)  |  Lugares libres: ${totalAvailable}  |  Sin mesa: ${unassignedConfirmed.length}`, 16, 17.2)

        // Botón interactivo "Volver al Croquis"
        const btnW = 36
        const btnH = 8.5
        const btnX = 287 - btnW - 3.5
        const btnY = 8.8
        doc.setFillColor(116, 69, 112)
        doc.roundedRect(btnX, btnY, btnW, btnH, 2, 2, 'F')
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(7.5)
        doc.setTextColor(255, 255, 255)
        doc.text('< Volver al Croquis', btnX + btnW / 2, btnY + btnH / 2 + 0.2, { align: 'center', baseline: 'middle' })
        doc.link(btnX, btnY, btnW, btnH, { pageNumber: 1 })
      }

      doc.addPage('a4', 'landscape')
      drawDetailPageHeader()

      const colCount = 3
      const colGap = 5.5
      const colW = (277 - colGap * (colCount - 1)) / colCount
      const startY = 24
      const maxY = 197
      let colIdx = 0
      let curY = startY

      const advancePosition = (cardH: number) => {
        if (curY + cardH > maxY) {
          colIdx++
          curY = startY
          if (colIdx >= colCount) {
            doc.addPage('a4', 'landscape')
            drawDetailPageHeader()
            colIdx = 0
            curY = startY
          }
        }
      }

      sortedTables.forEach(table => {
        const guests = [...table.guests].sort((a, b) => a.name.localeCompare(b.name, 'es'))
        const seated = guests.length
        const freeSeats = Math.max(0, table.capacity - seated)
        const palette = getTableStatusPalette(seated, table.capacity)

        const headerH = 9.5
        const dotsBarH = 5.5
        const rowH = guests.length > 18 ? 4.3 : 4.9
        const bodyH = guests.length > 0 ? guests.length * rowH : 6.5
        const footerH = freeSeats > 0 ? 5.5 : 0
        const cardH = headerH + dotsBarH + bodyH + footerH + 3

        advancePosition(cardH)

        const cardX = 10 + colIdx * (colW + colGap)
        const cardY = curY
        tablePageMap[table.id] = doc.getCurrentPageInfo().pageNumber

        // Contenedor de la tarjeta
        doc.setFillColor(255, 255, 255)
        doc.setDrawColor(palette.border[0], palette.border[1], palette.border[2])
        doc.setLineWidth(0.35)
        doc.roundedRect(cardX, cardY, colW, cardH, 2.2, 2.2, 'FD')

        // Encabezado coloreado de la tarjeta
        doc.setFillColor(palette.pill[0], palette.pill[1], palette.pill[2])
        doc.roundedRect(cardX, cardY, colW, headerH, 2.2, 2.2, 'F')
        doc.rect(cardX, cardY + headerH - 2.2, colW, 2.2, 'F')

        const numTag = table.number !== null && table.number !== undefined ? `MESA #${table.number}` : 'MESA'
        const statusText = freeSeats === 0 && table.capacity > 0 ? `${seated}/${table.capacity} LLENA` : `${seated}/${table.capacity} (${freeSeats} lib.)`

        doc.setFont('helvetica', 'bold')
        doc.setFontSize(7.2)
        const badgeW = doc.getTextWidth(statusText) + 4
        const titleMaxW = colW - badgeW - 6

        doc.setTextColor(255, 255, 255)
        const headerTitle = fitText(`${numTag} - ${table.name}`, titleMaxW, 8, 'bold')
        doc.text(headerTitle, cardX + 3, cardY + headerH / 2 + 0.2, { baseline: 'middle' })

        // Badge de ocupación en header de tarjeta
        doc.setFillColor(255, 255, 255)
        doc.roundedRect(cardX + colW - badgeW - 2.5, cardY + 2, badgeW, 5.5, 1.4, 1.4, 'F')
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(6.5)
        doc.setTextColor(palette.pill[0], palette.pill[1], palette.pill[2])
        doc.text(statusText, cardX + colW - badgeW / 2 - 2.5, cardY + 4.9, { align: 'center', baseline: 'middle' })

        // Barra visual de sillas (círculos representando cada lugar ocupado / libre)
        const dotY = cardY + headerH + dotsBarH / 2
        doc.setFillColor(palette.fill[0], palette.fill[1], palette.fill[2])
        doc.rect(cardX + 0.3, cardY + headerH, colW - 0.6, dotsBarH, 'F')

        const totalDots = Math.max(table.capacity, seated)
        const maxDotsRowW = colW - 6
        const dotSpacing = Math.min(4.2, maxDotsRowW / Math.max(1, totalDots))
        const dotR = Math.min(1.5, dotSpacing * 0.36)
        let dotX = cardX + 3 + dotR

        for (let i = 0; i < totalDots; i++) {
          const g = guests[i]
          if (g) {
            const isM = g.gender === 'M'
            doc.setFillColor(isM ? 79 : 219, isM ? 70 : 39, isM ? 229 : 119)
            doc.ellipse(dotX, dotY, dotR, dotR, 'F')
          } else {
            doc.setFillColor(255, 255, 255)
            doc.setDrawColor(148, 163, 184)
            doc.setLineWidth(0.25)
            doc.ellipse(dotX, dotY, dotR, dotR, 'FD')
          }
          dotX += dotSpacing
        }

        // Lista de invitados de la mesa
        let rowY = cardY + headerH + dotsBarH + 2
        if (guests.length === 0) {
          doc.setFont('helvetica', 'italic')
          doc.setFontSize(7.5)
          doc.setTextColor(148, 163, 184)
          doc.text('Mesa sin invitados asignados', cardX + colW / 2, rowY + 2.5, { align: 'center', baseline: 'middle' })
          rowY += 6.5
        } else {
          guests.forEach((g, idx) => {
            if (idx % 2 === 1) {
              doc.setFillColor(248, 250, 252)
              doc.rect(cardX + 0.5, rowY - 1.5, colW - 1, rowH, 'F')
            }

            // Casilla de check
            doc.setDrawColor(180, 190, 205)
            doc.setLineWidth(0.25)
            doc.rect(cardX + 3, rowY - 0.5, 2.8, 2.8)

            // Indicador H / M
            const isM = g.gender === 'M'
            doc.setFillColor(isM ? 79 : 219, isM ? 70 : 39, isM ? 229 : 119)
            doc.ellipse(cardX + 9.2, rowY + 0.9, 1.5, 1.5, 'F')
            doc.setFont('helvetica', 'bold')
            doc.setFontSize(4.2)
            doc.setTextColor(255, 255, 255)
            doc.text(isM ? 'H' : 'M', cardX + 9.2, rowY + 1.05, { align: 'center', baseline: 'middle' })

            // Número de silla + Nombre
            doc.setFont('helvetica', 'normal')
            doc.setFontSize(7.2)
            doc.setTextColor(100, 116, 139)
            doc.text(`${idx + 1}.`, cardX + 12.2, rowY + 1.1, { baseline: 'middle' })

            doc.setTextColor(30, 41, 59)
            const nameText = fitText(g.name, colW - 20, 7.6, 'bold')
            doc.text(nameText, cardX + 17.5, rowY + 1.1, { baseline: 'middle' })

            rowY += rowH
          })
        }

        // Pie de lugares libres si aplica
        if (freeSeats > 0) {
          doc.setFillColor(255, 251, 235)
          doc.rect(cardX + 0.5, cardY + cardH - footerH - 0.5, colW - 1, footerH, 'F')
          doc.setFont('helvetica', 'bold')
          doc.setFontSize(7)
          doc.setTextColor(180, 83, 9)
          doc.text(
            `+ ${freeSeats} ${freeSeats === 1 ? 'lugar disponible' : 'lugares disponibles'}`,
            cardX + colW / 2,
            cardY + cardH - footerH / 2 - 0.3,
            { align: 'center', baseline: 'middle' }
          )
        }

        curY += cardH + 4
      })

      // Tarjeta adicional de invitados confirmados SIN MESA (si existen)
      if (unassignedConfirmed.length > 0) {
        const chunkSize = 26
        for (let start = 0; start < unassignedConfirmed.length; start += chunkSize) {
          const chunk = unassignedConfirmed.slice(start, start + chunkSize)
          const rowH = 4.6
          const cardH = 9.5 + chunk.length * rowH + 4
          advancePosition(cardH)

          const cardX = 10 + colIdx * (colW + colGap)
          const cardY = curY

          doc.setFillColor(255, 255, 255)
          doc.setDrawColor(220, 38, 38)
          doc.setLineWidth(0.35)
          doc.roundedRect(cardX, cardY, colW, cardH, 2.2, 2.2, 'FD')

          doc.setFillColor(220, 38, 38)
          doc.roundedRect(cardX, cardY, colW, 9.5, 2.2, 2.2, 'F')
          doc.rect(cardX, cardY + 7.3, colW, 2.2, 'F')

          doc.setFont('helvetica', 'bold')
          doc.setFontSize(8)
          doc.setTextColor(255, 255, 255)
          const labelSuffix = start > 0 ? ' (cont.)' : ''
          doc.text(`SIN MESA ASIGNADA (${unassignedConfirmed.length})${labelSuffix}`, cardX + 3, cardY + 4.9, { baseline: 'middle' })

          let rowY = cardY + 12
          chunk.forEach((g, idx) => {
            doc.setFont('helvetica', 'normal')
            doc.setFontSize(7.4)
            doc.setTextColor(127, 29, 29)
            const txt = fitText(`${start + idx + 1}. ${g.name}`, colW - 6, 7.4, 'normal')
            doc.text(txt, cardX + 3, rowY + 0.5, { baseline: 'middle' })
            rowY += rowH
          })

          curY += cardH + 4
        }
      }
    }

    // =========================================================================
    // ENLACES INTERACTIVOS EN PÁGINA 1 Y NUMERACIÓN DE PÁGINAS
    // =========================================================================
    const totalPages = doc.getNumberOfPages()

    doc.setPage(1)
    tableLinkRects.forEach(rect => {
      const targetPage = tablePageMap[rect.tableId]
      if (targetPage && targetPage <= totalPages) {
        doc.link(rect.x, rect.y, rect.w, rect.h, { pageNumber: targetPage })
      }
    })

    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(7.2)
      if (i === 1) {
        doc.setTextColor(148, 163, 184)
        doc.text(`Página 1 de ${totalPages}`, 285, 196.5, { align: 'right', baseline: 'middle' })
      } else {
        doc.setTextColor(100, 116, 139)
        doc.text(`Página ${i} de ${totalPages}`, 285, 204.5, { align: 'right' })
      }
    }

    const filename = 'Croquis_Interactivo_Mesas_MO.pdf'
    const pdfBuffer = doc.output('arraybuffer')
    if (mode === 'preview' && !isIOSDevice()) {
      const pdfBlob = new Blob([pdfBuffer], { type: 'application/pdf' })
      const pdfUrl = URL.createObjectURL(pdfBlob)
      const opened = window.open(pdfUrl, '_blank')
      if (!opened) {
        triggerDirectDownload(pdfBuffer, filename, 'application/pdf')
      }
      setTimeout(() => URL.revokeObjectURL(pdfUrl), 60000)
    } else {
      triggerDirectDownload(pdfBuffer, filename, 'application/pdf')
    }
  }

  const getShapeLabel = (shape: string) => {
    if (shape === 'ROUND') return 'Redonda'
    if (shape === 'SQUARE') return 'Cuadrada'
    if (shape === 'RECTANGULAR') return 'Rectangular'
    return shape
  }

  const getReportDataset = () => {
    const sortedTables = [...initialTables].sort((a, b) => {
      const aHasNum = a.number !== null && a.number !== undefined
      const bHasNum = b.number !== null && b.number !== undefined
      if (aHasNum && bHasNum) return (a.number as number) - (b.number as number)
      if (aHasNum) return -1
      if (bHasNum) return 1
      return a.name.localeCompare(b.name, 'es')
    })

    const tableGroups = sortedTables.map(table => {
      const guests = [...table.guests]
        .filter(g => g.rsvpStatus === 'CONFIRMED')
        .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      return { table, guests }
    })

    const unassignedConfirmed = [...initialGuests]
      .filter(g => g.tableId === null && g.rsvpStatus === 'CONFIRMED')
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))

    const alphabeticalGuests: {
      name: string
      gender: string
      tableNumber: string
      tableName: string
      hasTable: boolean
    }[] = []

    let totalAssigned = 0
    tableGroups.forEach(({ table, guests }) => {
      const numLabel = table.number !== null && table.number !== undefined ? `Mesa #${table.number}` : 'Sin N°'
      guests.forEach(g => {
        totalAssigned++
        alphabeticalGuests.push({
          name: g.name,
          gender: g.gender === 'M' ? 'Hombre' : 'Mujer',
          tableNumber: numLabel,
          tableName: table.name,
          hasTable: true
        })
      })
    })

    unassignedConfirmed.forEach(g => {
      alphabeticalGuests.push({
        name: g.name,
        gender: g.gender === 'M' ? 'Hombre' : 'Mujer',
        tableNumber: 'SIN MESA',
        tableName: 'Pendiente de asignar',
        hasTable: false
      })
    })

    alphabeticalGuests.sort((a, b) => a.name.localeCompare(b.name, 'es'))

    return {
      sortedTables,
      tableGroups,
      unassignedConfirmed,
      alphabeticalGuests,
      totalAssigned,
      totalConfirmed: totalAssigned + unassignedConfirmed.length
    }
  }

  const handleExportPDF = (mode: 'download' | 'preview' = 'download') => {
    setShowReportsMenu(false)

    const {
      tableGroups,
      unassignedConfirmed,
      alphabeticalGuests,
      totalAssigned,
      totalConfirmed
    } = getReportDataset()

    const doc = new jsPDF()
    const brandPurple: [number, number, number] = [116, 69, 112]
    const goldColor: [number, number, number] = [165, 160, 90]
    const todayStr = new Date().toLocaleDateString('es-MX')

    // === SECCIÓN 1: INVITADOS CLASIFICADOS POR NÚMERO DE MESA ===
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(20)
    doc.setTextColor(brandPurple[0], brandPurple[1], brandPurple[2])
    doc.text('M & O - Invitados Clasificados por Mesa', 105, 18, { align: 'center' })

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(90, 90, 90)
    doc.text(
      `Fecha: ${todayStr}  |  Confirmados: ${totalConfirmed}  |  Con mesa: ${totalAssigned}  |  Sin mesa: ${unassignedConfirmed.length}`,
      105,
      25,
      { align: 'center' }
    )

    const groupedRows: any[] = []

    tableGroups.forEach(({ table, guests }) => {
      const mesaNumero = table.number !== null && table.number !== undefined ? `Mesa #${table.number}` : 'Mesa sin número'
      groupedRows.push([
        {
          content: `${mesaNumero} - ${table.name}   (${guests.length} / ${table.capacity} lugares)`,
          colSpan: 5,
          styles: {
            fillColor: [243, 236, 243],
            textColor: [90, 48, 86],
            fontStyle: 'bold',
            fontSize: 10
          }
        }
      ])

      if (guests.length === 0) {
        groupedRows.push([
          {
            content: 'Sin invitados asignados en esta mesa',
            colSpan: 5,
            styles: { textColor: [140, 140, 140], fontStyle: 'italic', halign: 'center' }
          }
        ])
      } else {
        guests.forEach((g, idx) => {
          groupedRows.push([
            '',
            String(idx + 1),
            g.name,
            g.gender === 'M' ? 'Hombre' : 'Mujer',
            table.number !== null && table.number !== undefined ? `#${table.number}` : 'S/N'
          ])
        })
      }
    })

    if (unassignedConfirmed.length > 0) {
      groupedRows.push([
        {
          content: `SIN MESA ASIGNADA (${unassignedConfirmed.length} personas)`,
          colSpan: 5,
          styles: {
            fillColor: [254, 242, 242],
            textColor: [185, 28, 28],
            fontStyle: 'bold',
            fontSize: 10
          }
        }
      ])
      unassignedConfirmed.forEach((g, idx) => {
        groupedRows.push([
          '',
          String(idx + 1),
          g.name,
          g.gender === 'M' ? 'Hombre' : 'Mujer',
          'SIN MESA'
        ])
      })
    }

    autoTable(doc, {
      head: [['Check', 'N°', 'Nombre del Invitado', 'Género', 'N° Mesa']],
      body: groupedRows,
      startY: 32,
      headStyles: { fillColor: brandPurple, textColor: [255, 255, 255], fontStyle: 'bold' },
      columnStyles: {
        0: { cellWidth: 18, halign: 'center' },
        1: { cellWidth: 14, halign: 'center' },
        2: { cellWidth: 'auto', fontStyle: 'bold' },
        3: { cellWidth: 26, halign: 'center' },
        4: { cellWidth: 26, halign: 'center', fontStyle: 'bold' }
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 4 && data.cell.raw === 'SIN MESA') {
          data.cell.styles.textColor = [185, 28, 28]
        }
      },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 0 && !(data.cell.raw as any)?.colSpan) {
          doc.setDrawColor(180, 180, 180)
          doc.setLineWidth(0.4)
          doc.rect(data.cell.x + 6.5, data.cell.y + 2.2, 4.5, 4.5)
        }
      },
      styles: { fontSize: 9.5, cellPadding: 2.8, textColor: [45, 45, 45] }
    })

    // === SECCIÓN 2: LISTA ALFABÉTICA DE RECEPCIÓN (HOSTESS) ===
    doc.addPage()
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(18)
    doc.setTextColor(goldColor[0], goldColor[1], goldColor[2])
    doc.text('M & O - Lista Alfabética de Recepción (Hostess)', 105, 18, { align: 'center' })

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(100, 100, 100)
    doc.text('Ordenada alfabéticamente para ubicar rápidamente la mesa de cada invitado en la entrada.', 105, 25, { align: 'center' })

    const alphaRows = alphabeticalGuests.map(g => [
      '',
      g.name,
      g.tableNumber,
      g.tableName
    ])

    autoTable(doc, {
      head: [['Check', 'Nombre del Invitado', 'N° Mesa', 'Nombre de Mesa']],
      body: alphaRows,
      startY: 32,
      headStyles: { fillColor: goldColor, textColor: [255, 255, 255], fontStyle: 'bold' },
      columnStyles: {
        0: { cellWidth: 18, halign: 'center' },
        1: { cellWidth: 'auto', fontStyle: 'bold' },
        2: { cellWidth: 30, halign: 'center', fontStyle: 'bold' },
        3: { cellWidth: 48 }
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 2 && data.cell.raw === 'SIN MESA') {
          data.cell.styles.textColor = [185, 28, 28]
        }
      },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 0) {
          doc.setDrawColor(180, 180, 180)
          doc.setLineWidth(0.4)
          doc.rect(data.cell.x + 6.5, data.cell.y + 2.2, 4.5, 4.5)
        }
      },
      alternateRowStyles: { fillColor: [252, 251, 246] },
      styles: { fontSize: 9.5, cellPadding: 2.8, textColor: [45, 45, 45] }
    })

    // Numeración de páginas
    const totalPages = doc.getNumberOfPages()
    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i)
      doc.setFontSize(8.5)
      doc.setTextColor(140, 140, 140)
      doc.text(`Página ${i} de ${totalPages}`, 105, 290, { align: 'center' })
    }

    const filename = 'Reporte_Invitados_Por_Mesa_MO.pdf'
    const pdfBuffer = doc.output('arraybuffer')
    if (mode === 'preview' && !isIOSDevice()) {
      const pdfBlob = new Blob([pdfBuffer], { type: 'application/pdf' })
      const pdfUrl = URL.createObjectURL(pdfBlob)
      const opened = window.open(pdfUrl, '_blank')
      if (!opened) {
        triggerDirectDownload(pdfBuffer, filename, 'application/pdf')
      }
      setTimeout(() => URL.revokeObjectURL(pdfUrl), 60000)
    } else {
      triggerDirectDownload(pdfBuffer, filename, 'application/pdf')
    }
  }

  const handleExportExcel = () => {
    setShowReportsMenu(false)
    const {
      tableGroups,
      unassignedConfirmed,
      alphabeticalGuests,
      totalAssigned,
      totalConfirmed
    } = getReportDataset()

    const todayStr = new Date().toLocaleDateString('es-MX')
    const wb = XLSX.utils.book_new()

    // --- HOJA 1: INVITADOS CLASIFICADOS POR NÚMERO DE MESA ---
    const byTableHeader = [
      ['BODA MARITERE & OMAR'],
      ['Reporte de Invitados Clasificados por Número de Mesa'],
      [`Generado el: ${todayStr} | Total Confirmados: ${totalConfirmed} | Con Mesa: ${totalAssigned} | Sin Mesa: ${unassignedConfirmed.length}`],
      [],
      ['N° Mesa', 'Nombre de Mesa', 'Ocupación Mesa', 'Asiento', 'Nombre del Invitado', 'Género']
    ]

    const byTableRows: (string | number)[][] = []
    tableGroups.forEach(({ table, guests }) => {
      const mesaNumValue = table.number !== null && table.number !== undefined ? table.number : 'Sin número'
      const ocupacion = `${guests.length} / ${table.capacity}`
      guests.forEach((g, idx) => {
        byTableRows.push([
          mesaNumValue,
          table.name,
          ocupacion,
          idx + 1,
          g.name,
          g.gender === 'M' ? 'Hombre' : 'Mujer'
        ])
      })
    })

    unassignedConfirmed.forEach((g, idx) => {
      byTableRows.push([
        'SIN MESA',
        'Pendiente de asignar',
        '-',
        idx + 1,
        g.name,
        g.gender === 'M' ? 'Hombre' : 'Mujer'
      ])
    })

    const wsByTable = XLSX.utils.aoa_to_sheet([...byTableHeader, ...byTableRows])
    wsByTable['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 5 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 5 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: 5 } }
    ]
    wsByTable['!cols'] = [
      { wch: 14 },
      { wch: 28 },
      { wch: 16 },
      { wch: 10 },
      { wch: 36 },
      { wch: 12 }
    ]
    XLSX.utils.book_append_sheet(wb, wsByTable, 'Por Mesa')

    // --- HOJA 2: LISTA ALFABÉTICA (HOSTESS) ---
    const alphaHeader = [
      ['BODA MARITERE & OMAR'],
      ['Lista Alfabética de Invitados con Mesa Asignada'],
      [`Generado el: ${todayStr} | Total Confirmados: ${totalConfirmed}`],
      [],
      ['Nombre del Invitado', 'N° Mesa', 'Nombre de Mesa', 'Género']
    ]
    const alphaRows = alphabeticalGuests.map(g => [
      g.name,
      g.tableNumber,
      g.tableName,
      g.gender
    ])
    const wsAlpha = XLSX.utils.aoa_to_sheet([...alphaHeader, ...alphaRows])
    wsAlpha['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 3 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: 3 } }
    ]
    wsAlpha['!cols'] = [
      { wch: 36 },
      { wch: 14 },
      { wch: 28 },
      { wch: 12 }
    ]
    XLSX.utils.book_append_sheet(wb, wsAlpha, 'Lista Alfabética')

    // --- HOJA 3: RESUMEN DE CAPACIDAD POR MESA ---
    const summaryHeader = [
      ['BODA MARITERE & OMAR'],
      ['Resumen de Mesas y Capacidad'],
      [`Generado el: ${todayStr} | Total de Mesas: ${tableGroups.length}`],
      [],
      ['N° Mesa', 'Nombre de Mesa', 'Forma', 'Invitados Asignados', 'Capacidad Máxima', 'Lugares Libres', 'Estado']
    ]

    let sumAssigned = 0
    let sumCapacity = 0
    const summaryRows: (string | number)[][] = tableGroups.map(({ table, guests }) => {
      const assigned = guests.length
      const available = Math.max(0, table.capacity - assigned)
      sumAssigned += assigned
      sumCapacity += table.capacity
      const status = assigned >= table.capacity ? 'Llena' : assigned === 0 ? 'Vacía' : 'Disponible'
      return [
        table.number !== null && table.number !== undefined ? table.number : 'Sin número',
        table.name,
        getShapeLabel(table.shape),
        assigned,
        table.capacity,
        available,
        status
      ]
    })

    summaryRows.push([
      'TOTALES',
      `${tableGroups.length} mesas`,
      '',
      sumAssigned,
      sumCapacity,
      Math.max(0, sumCapacity - sumAssigned),
      unassignedConfirmed.length > 0 ? `${unassignedConfirmed.length} sin mesa` : 'Completo'
    ])

    const wsSummary = XLSX.utils.aoa_to_sheet([...summaryHeader, ...summaryRows])
    wsSummary['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 6 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 6 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: 6 } }
    ]
    wsSummary['!cols'] = [
      { wch: 14 },
      { wch: 28 },
      { wch: 14 },
      { wch: 20 },
      { wch: 18 },
      { wch: 16 },
      { wch: 16 }
    ]
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumen de Mesas')

    const xlsxBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
    triggerDirectDownload(
      xlsxBuffer,
      'Reporte_Invitados_Por_Mesa_MO.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )
  }

  const openEditTableModal = (table: Table) => {
    setHoveredTableInfo(null)
    setEditingTable(table)
    setEditTableNumber(table.number !== null && table.number !== undefined ? table.number : '')
    setEditTableName(table.name)
    setEditTableCapacity(table.capacity)
    setEditTableShape(table.shape)
    setEditTableError(null)
  }

  const handleSaveTableEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingTable) return

    const trimmedName = editTableName.trim()
    if (!trimmedName) {
      setEditTableError('El nombre de la mesa es obligatorio.')
      return
    }

    const parsedCap = typeof editTableCapacity === 'number' ? editTableCapacity : parseInt(String(editTableCapacity), 10)
    if (!Number.isFinite(parsedCap) || parsedCap < 1 || parsedCap > 30) {
      setEditTableError('La capacidad máxima debe estar entre 1 y 30 sillas.')
      return
    }

    if (parsedCap < editingTable.guests.length) {
      setEditTableError(`Esta mesa tiene ${editingTable.guests.length} invitados sentados. Quita invitados antes de reducir la capacidad por debajo de ${editingTable.guests.length}.`)
      return
    }

    const parsedNum = editTableNumber === '' ? null : Number(editTableNumber)
    setIsSavingTable(true)
    setEditTableError(null)

    try {
      const result = await updateTable(editingTable.id, {
        name: trimmedName,
        capacity: parsedCap,
        number: parsedNum,
        shape: editTableShape
      })

      if (!result.ok) {
        setEditTableError(result.error || 'No se pudo actualizar la mesa.')
        return
      }

      setEditingTable(null)
    } catch (err) {
      setEditTableError('Ocurrió un error al guardar los cambios. Intenta de nuevo.')
    } finally {
      setIsSavingTable(false)
    }
  }

  useEffect(() => {
    if (!editingTable) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingTable(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editingTable])

  const handleAddTable = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newTableName.trim()) return
    const num = newTableNumber !== '' ? newTableNumber : undefined
    const cap = typeof newTableCapacity === 'number' && newTableCapacity >= 1 ? newTableCapacity : 8
    await createTable(newTableName.trim(), cap, newTableShape, num)
    setNewTableName('')
    if (typeof newTableNumber === 'number') setNewTableNumber(newTableNumber + 1)
    setShowAddMenu(false)
  }

  const handleAddLayout = async (type: string, name: string) => {
    await createLayoutElement(type, name)
    setShowAddMenu(false)
  }

  const handleItemPointerDown = (e: React.PointerEvent<HTMLDivElement>, type: 'TABLE' | 'LAYOUT', id: number, currentX: number, currentY: number) => {
    if ((e.target as HTMLElement).closest('button, select, input, .context-menu')) {
      return
    }
    
    e.stopPropagation()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Ignorar si el navegador móvil no permite captura en este puntero
    }
    
    dragRef.current = {
      id, type,
      startX: e.clientX, startY: e.clientY,
      startPosX: currentX, startPosY: currentY,
      pointerId: e.pointerId
    }
    
    setHoveredTableInfo(null)
    setSelectedItem({ type, id })
  }

  const handleItemPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    e.stopPropagation()
    
    const drag = dragRef.current
    const dx = (e.clientX - drag.startX) / zoom
    const dy = (e.clientY - drag.startY) / zoom
    
    let newX = drag.startPosX + dx
    let newY = drag.startPosY + dy
    
    newX = Math.max(0, Math.min(newX, 2400))
    newY = Math.max(0, Math.min(newY, 1700))
    
    setPositionOverrides(prev => ({
      ...prev,
      [`${drag.type}_${drag.id}`]: {
        ...prev[`${drag.type}_${drag.id}`],
        x: newX, y: newY
      }
    }))
  }

  const handleItemPointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    e.stopPropagation()
    
    const drag = dragRef.current
    try {
      e.currentTarget.releasePointerCapture(drag.pointerId)
    } catch {
      // Ignorar si la captura ya fue liberada
    }
    dragRef.current = null
    
    const override = positionOverrides[`${drag.type}_${drag.id}`]
    if (override) {
      if (drag.type === 'TABLE') {
        await updateTablePosition(drag.id, override.x, override.y)
      } else {
        await updateLayoutElementPosition(drag.id, override.x, override.y)
      }
    }
  }

  const onDragStartGuest = (e: React.DragEvent, guestId: number) => {
    e.dataTransfer.setData('type', 'GUEST')
    e.dataTransfer.setData('id', guestId.toString())
  }

  const onDragOverCanvas = (e: React.DragEvent) => e.preventDefault()

  const onDropGuestOnTable = async (guestId: number, tableId: number) => {
    const table = initialTables.find(t => t.id === tableId)
    if (table && table.guests.length < table.capacity) {
      await assignGuestToTable(guestId, tableId)
    } else {
      alert('La mesa ya está llena')
    }
  }

  const handleResize = async (id: number, currentW: number, currentH: number, deltaW: number, deltaH: number) => {
    await updateLayoutElementSize(id, Math.max(100, currentW + deltaW), Math.max(100, currentH + deltaH))
  }

  const unassignedGuests = initialGuests.filter(g => 
    g.tableId === null && g.rsvpStatus === 'CONFIRMED' && g.name.toLowerCase().includes(guestSearch.toLowerCase())
  )

  const centerMapOnContent = (autoFitZoom = true, smooth = true) => {
    const container = containerRef.current
    const canvasEl = canvasRef.current
    if (!container || !canvasEl) return

    // Calcular el bounding box real de todas las mesas (con sus sillas) y elementos del salón
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    initialLayout.forEach(l => {
      const override = positionOverrides[`LAYOUT_${l.id}`]
      const x = override ? override.x : l.x_position
      const y = override ? override.y : l.y_position
      const r = override && override.r !== undefined ? override.r : (l.rotation || 0)
      const isRot90 = (r % 180) !== 0
      const cx = x + l.width / 2
      const cy = y + l.height / 2
      const effW = isRot90 ? l.height : l.width
      const effH = isRot90 ? l.width : l.height
      minX = Math.min(minX, cx - effW / 2)
      minY = Math.min(minY, cy - effH / 2)
      maxX = Math.max(maxX, cx + effW / 2)
      maxY = Math.max(maxY, cy + effH / 2)
    })

    initialTables.forEach(t => {
      const geom = getTableGeometry(t.shape, t.capacity, t.guests.length)
      const override = positionOverrides[`TABLE_${t.id}`]
      const x = override ? override.x : t.x_position
      const y = override ? override.y : t.y_position
      const r = override && override.r !== undefined ? override.r : (t.rotation || 0)
      const isRot90 = (r % 180) !== 0
      const cx = x + geom.width / 2
      const cy = y + geom.height / 2
      const halo = geom.seatExtent + 8
      const effW = (isRot90 ? geom.height : geom.width) + halo * 2
      const effH = (isRot90 ? geom.width : geom.height) + halo * 2
      minX = Math.min(minX, cx - effW / 2)
      minY = Math.min(minY, cy - effH / 2)
      maxX = Math.max(maxX, cx + effW / 2)
      maxY = Math.max(maxY, cy + effH / 2)
    })

    const hasContent = Number.isFinite(minX) && Number.isFinite(maxX)
    const targetX = hasContent ? (minX + maxX) / 2 : 1250
    const targetY = hasContent ? (minY + maxY) / 2 : 900

    let nextZoom = zoom
    if (autoFitZoom && hasContent) {
      const contentW = Math.max(200, maxX - minX + 40)
      const contentH = Math.max(200, maxY - minY + 40)
      const availW = Math.max(240, container.clientWidth - 28)
      const availH = Math.max(240, container.clientHeight - 140)
      const fitScale = Math.min(availW / contentW, availH / contentH)
      nextZoom = Number(Math.max(0.2, Math.min(1, fitScale)).toFixed(2))
      setZoom(nextZoom)
    }

    const scrollToCenter = () => {
      const c = containerRef.current
      const el = canvasRef.current
      if (!c || !el) return
      const left = el.offsetLeft + targetX * nextZoom - c.clientWidth / 2
      const top = el.offsetTop + targetY * nextZoom - c.clientHeight / 2
      c.scrollTo({
        left: Math.max(0, left),
        top: Math.max(0, top),
        behavior: smooth ? 'smooth' : 'auto'
      })
    }

    requestAnimationFrame(() => {
      setTimeout(scrollToCenter, 60)
    })
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      centerMapOnContent(typeof window !== 'undefined' && window.innerWidth < 1024, false)
    }, 80)
    return () => clearTimeout(timer)
  }, [])

  // Bloquear scroll del body en modo pantalla completa (compatible con iPhone Safari y Brave)
  useEffect(() => {
    if (isFullscreen) {
      const prevOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      return () => {
        document.body.style.overflow = prevOverflow
      }
    }
  }, [isFullscreen])

  // Sincronizar salida de pantalla completa nativa (tecla ESC en PC/Android)
  useEffect(() => {
    const syncNativeFullscreen = () => {
      const nativeEl = document.fullscreenElement || (document as any).webkitFullscreenElement
      if (!nativeEl) {
        setIsFullscreen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen && !editingTable) {
        setIsFullscreen(false)
      }
    }
    document.addEventListener('fullscreenchange', syncNativeFullscreen)
    document.addEventListener('webkitfullscreenchange', syncNativeFullscreen)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('fullscreenchange', syncNativeFullscreen)
      document.removeEventListener('webkitfullscreenchange', syncNativeFullscreen)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isFullscreen, editingTable])

  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button, select, .context-menu')) return
    setSelectedItem(null)
    setHoveredTableInfo(null)
    setShowAddMenu(false)
    setShowReportsMenu(false)
    // En pantallas táctiles (iPhone Safari/Brave), dejamos el scroll nativo con inercia de overflow-auto
    if (e.pointerType === 'touch') return
    setIsPanning(true)
    setPanStart({ x: e.clientX, y: e.clientY })
    if (containerRef.current) {
      containerRef.current.style.cursor = 'grabbing'
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // Ignorar en navegadores móviles que no soportan captura en este gesto
      }
    }
  }

  const handleCanvasPointerMove = (e: React.PointerEvent) => {
    if (!isPanning || !containerRef.current) return
    const dx = e.clientX - panStart.x
    const dy = e.clientY - panStart.y
    containerRef.current.scrollLeft -= dx
    containerRef.current.scrollTop -= dy
    setPanStart({ x: e.clientX, y: e.clientY })
  }

  const handleCanvasPointerUp = (e: React.PointerEvent) => {
    setIsPanning(false)
    if (containerRef.current) {
      containerRef.current.style.cursor = 'default'
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // Ignorar si la captura ya fue liberada
      }
    }
  }

  const handleToggleFullscreen = () => {
    const wrapper = wrapperRef.current
    if (!wrapper) return

    const willEnter = !isFullscreen
    setShowReportsMenu(false)
    setHoveredTableInfo(null)
    // 1) Activar/desactivar pantalla completa por CSS (funciona en iPhone Safari, Brave, Chrome iOS y escritorio)
    setIsFullscreen(willEnter)

    // 2) En dispositivos que sí soportan Fullscreen API nativa (PC/Android), también la activamos sin romper iOS
    try {
      const anyWrapper = wrapper as any
      const anyDoc = document as any
      if (willEnter) {
        if (typeof anyWrapper.requestFullscreen === 'function') {
          Promise.resolve(anyWrapper.requestFullscreen()).catch(() => {})
        } else if (typeof anyWrapper.webkitRequestFullscreen === 'function') {
          Promise.resolve(anyWrapper.webkitRequestFullscreen()).catch(() => {})
        }
      } else {
        if (anyDoc.fullscreenElement && typeof anyDoc.exitFullscreen === 'function') {
          Promise.resolve(anyDoc.exitFullscreen()).catch(() => {})
        } else if (anyDoc.webkitFullscreenElement && typeof anyDoc.webkitExitFullscreen === 'function') {
          Promise.resolve(anyDoc.webkitExitFullscreen()).catch(() => {})
        }
      }
    } catch {
      // Fallback CSS ya está activo
    }

    // 3) Re-centrar y ajustar el plano automáticamente al nuevo tamaño de pantalla (dos pasadas por el ajuste de barra en iOS)
    setTimeout(() => {
      centerMapOnContent(true, false)
    }, 120)
    setTimeout(() => {
      centerMapOnContent(true, false)
    }, 360)
  }

  const handleCenterMap = () => {
    setShowReportsMenu(false)
    centerMapOnContent(true, true)
  }

  const renderSeats = (table: Table, geom: ReturnType<typeof getTableGeometry>, rot: number) => {
    return geom.seats.map((pos, i) => {
      const guest = table.guests[i]
      const isSeatHovered = Boolean(
        guest &&
        hoveredTableInfo?.tableId === table.id &&
        hoveredTableInfo.hoveredGuestId === guest.id
      )
      return (
        <div
          key={`seat-${table.id}-${i}`}
          onMouseEnter={() => showTableHoverCard(table.id, guest ? guest.id : null)}
          style={{
            position: 'absolute',
            left: `${pos.x}px`,
            top: `${pos.y}px`,
            width: `${SEAT_SIZE}px`,
            height: `${SEAT_SIZE}px`,
            transform: `translate(-50%, -50%) rotate(${pos.outwardDeg}deg)`
          }}
          className="pointer-events-auto flex items-center justify-center"
        >
          {/* Respaldo curvo de silla en madera mirando hacia afuera de la mesa */}
          <span
            className="absolute -top-[4px] left-1/2 -translate-x-1/2 w-[20px] h-[5px] rounded-t-full pointer-events-none"
            style={{
              background: isLightMode
                ? 'linear-gradient(180deg, #b88454 0%, #7d4e29 100%)'
                : 'linear-gradient(180deg, #a77142 0%, #5c3519 100%)',
              border: '1px solid rgba(255, 224, 180, 0.35)',
              boxShadow: '0 -1px 3px rgba(0,0,0,0.45)'
            }}
          />

          {/* Asiento / cojín de la silla */}
          <div
            className={`w-full h-full rounded-full flex items-center justify-center text-[10px] border-2 transition-all
              ${isSeatHovered ? 'scale-110 ring-2 ring-amber-300/90' : ''}
              ${guest
                ? (guest.gender === 'M'
                  ? (isLightMode ? 'bg-indigo-100 border-indigo-500 text-indigo-900 shadow-[0_2px_6px_rgba(30,20,10,0.3)]' : 'bg-indigo-900/95 border-indigo-400 text-indigo-100 shadow-[0_2px_8px_rgba(0,0,0,0.65)]')
                  : (isLightMode ? 'bg-pink-100 border-pink-500 text-pink-900 shadow-[0_2px_6px_rgba(30,20,10,0.3)]' : 'bg-pink-900/95 border-pink-400 text-pink-100 shadow-[0_2px_8px_rgba(0,0,0,0.65)]'))
                : (isLightMode
                  ? 'bg-amber-50/95 border-dashed border-amber-800/40 text-transparent shadow-[0_2px_4px_rgba(30,20,10,0.18)]'
                  : 'bg-[#2a1d14]/90 border-dashed border-amber-200/35 text-transparent shadow-[0_2px_6px_rgba(0,0,0,0.5)]')}`}
          >
            <span
              className="leading-none select-none"
              style={{ transform: `rotate(${-(rot + pos.outwardDeg)}deg)` }}
            >
              {guest ? (guest.gender === 'M' ? '👨' : '👩') : ''}
            </span>
          </div>
        </div>
      )
    })
  }

  return (
    <div
      ref={wrapperRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[100] flex flex-col w-screen h-[100dvh] overflow-hidden bg-slate-950 text-slate-200 font-sans'
          : 'flex flex-col h-[calc(100vh-64px)] w-full overflow-hidden bg-slate-950 text-slate-200 font-sans relative rounded-2xl border border-white/5'
      }
    >
      
      {/* HEADER / TOP CONTROLS */}
      <div
        className="absolute left-3 right-3 sm:left-4 sm:right-4 z-50 flex justify-between items-start gap-2 pointer-events-none"
        style={{ top: isFullscreen ? 'max(0.75rem, env(safe-area-inset-top))' : '1rem' }}
      >
        {/* Zoom, Fullscreen & Direct Download Controls */}
        <div className="relative pointer-events-auto max-w-[calc(100%-86px)] sm:max-w-[calc(100%-155px)]">
          <div className="flex flex-wrap items-center gap-1 sm:gap-1.5 bg-slate-900/90 backdrop-blur-xl p-1.5 rounded-2xl shadow-2xl border border-white/10">
            <button
              type="button"
              onClick={handleToggleFullscreen}
              className={`px-2.5 sm:px-3.5 h-9 sm:h-10 flex items-center justify-center gap-1.5 rounded-xl font-bold text-xs sm:text-sm border transition-all
                ${isFullscreen
                  ? 'bg-rose-500/25 text-rose-200 hover:bg-rose-500/40 border-rose-400/35'
                  : 'bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/40 border-indigo-500/25'}`}
              title={isFullscreen ? 'Salir de pantalla completa' : 'Ver plano en pantalla completa'}
            >
              <span>{isFullscreen ? '✕' : '⛶'}</span>
              <span className={isFullscreen ? 'inline' : 'hidden sm:inline'}>{isFullscreen ? 'Salir' : 'Pantalla'}</span>
            </button>

            <button
              type="button"
              onClick={handleCenterMap}
              className="px-2.5 sm:px-3 h-9 sm:h-10 flex items-center justify-center gap-1 bg-white/5 hover:bg-white/15 text-slate-200 rounded-xl font-bold text-xs sm:text-sm border border-white/10 transition-all"
              title="Centrar y ajustar todas las mesas a la pantalla"
            >
              <span>🎯</span>
              <span className="hidden md:inline">Centrar</span>
            </button>

            <div className="w-px h-7 bg-white/10 mx-0.5 hidden sm:block"></div>

            <button
              type="button"
              onClick={() => setZoom(z => Number(Math.max(0.2, z - 0.1).toFixed(2)))}
              className="w-8 sm:w-9 h-9 sm:h-10 flex items-center justify-center hover:bg-white/10 rounded-xl font-bold text-lg sm:text-xl transition-colors"
              title="Alejar"
            >
              -
            </button>
            <span className="px-1 sm:px-2 flex items-center justify-center text-xs sm:text-sm font-semibold min-w-[40px]">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom(z => Number(Math.min(2, z + 0.1).toFixed(2)))}
              className="w-8 sm:w-9 h-9 sm:h-10 flex items-center justify-center hover:bg-white/10 rounded-xl font-bold text-lg sm:text-xl transition-colors"
              title="Acercar"
            >
              +
            </button>

            <div className="w-px h-7 bg-white/10 mx-0.5 hidden sm:block"></div>

            <button
              type="button"
              onClick={() => setIsLightMode(!isLightMode)}
              className="w-8 sm:w-9 h-9 sm:h-10 flex items-center justify-center hover:bg-white/10 rounded-xl text-base sm:text-lg transition-colors"
              title="Alternar Modo Claro/Oscuro"
            >
              {isLightMode ? '🌙' : '☀️'}
            </button>

            <div className="w-px h-7 bg-white/10 mx-0.5"></div>

            {/* Botón directo de Descargas (funciona perfecto en iPhone Safari/Brave y móvil) */}
            <button
              type="button"
              onClick={() => setShowReportsMenu(prev => !prev)}
              className={`px-2.5 sm:px-3.5 h-9 sm:h-10 flex items-center justify-center gap-1.5 rounded-xl font-bold text-xs sm:text-sm border transition-all
                ${showReportsMenu
                  ? 'bg-amber-500/30 text-amber-100 border-amber-400/50'
                  : 'bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 border-amber-400/30'}`}
              title="Descargar reportes en PDF y Excel"
            >
              <span>⬇️</span>
              <span>Reportes</span>
            </button>

            {/* Accesos directos rápidos en pantallas grandes */}
            <div className="hidden xl:flex items-center gap-1.5 pl-1 border-l border-white/10">
              <button
                type="button"
                onClick={() => handleExportMapPDF('download')}
                className="px-3 h-10 flex items-center justify-center gap-1.5 hover:bg-white/10 rounded-xl font-bold text-xs transition-colors text-slate-200"
                title="Descargar Croquis del Salón en PDF"
              >
                🗺️ Croquis PDF
              </button>
              <button
                type="button"
                onClick={() => handleExportPDF('download')}
                className="px-3 h-10 flex items-center justify-center gap-1.5 bg-purple-500/20 hover:bg-purple-500/35 text-purple-200 border border-purple-500/25 rounded-xl font-bold text-xs transition-colors"
                title="Descargar Reporte PDF de Invitados por Mesa"
              >
                📄 Lista PDF
              </button>
              <button
                type="button"
                onClick={handleExportExcel}
                className="px-3 h-10 flex items-center justify-center gap-1.5 bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 border border-emerald-500/25 rounded-xl font-bold text-xs transition-colors"
                title="Descargar Reporte Excel de Invitados por Mesa"
              >
                📊 Excel
              </button>
            </div>
          </div>

          {/* Menú desplegable de Descargas Directas (Croquis PDF, Lista PDF y Excel) */}
          {showReportsMenu && (
            <div className="mt-2 w-[290px] sm:w-[320px] bg-slate-900/95 backdrop-blur-2xl rounded-2xl border border-white/15 shadow-2xl p-3 space-y-2 animate-in fade-in slide-in-from-top-2 duration-150">
              <div className="flex items-center justify-between px-1 pb-1.5 border-b border-white/10">
                <span className="text-xs font-bold uppercase tracking-wider text-amber-300">
                  Descargar Reportes
                </span>
                <button
                  type="button"
                  onClick={() => setShowReportsMenu(false)}
                  className="w-6 h-6 rounded-full hover:bg-white/10 flex items-center justify-center text-slate-400 hover:text-white text-sm"
                >
                  ×
                </button>
              </div>

              {/* Croquis PDF */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleExportMapPDF('download')}
                  className="flex-1 flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/30 border border-amber-400/30 text-left transition-all"
                >
                  <span className="text-lg">🗺️</span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-amber-100">Descargar Croquis (PDF)</p>
                    <p className="text-[10px] text-slate-400 truncate">Plano de mesas en madera + detalle</p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportMapPDF('preview')}
                  className="hidden sm:flex w-10 h-11 items-center justify-center rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-slate-300 text-sm transition-colors"
                  title="Ver Croquis en nueva pestaña"
                >
                  👁️
                </button>
              </div>

              {/* Lista por Mesas PDF */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleExportPDF('download')}
                  className="flex-1 flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-purple-500/15 hover:bg-purple-500/30 border border-purple-400/30 text-left transition-all"
                >
                  <span className="text-lg">📄</span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-purple-100">Descargar Lista por Mesas (PDF)</p>
                    <p className="text-[10px] text-slate-400 truncate">Invitados clasificados + lista A-Z</p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportPDF('preview')}
                  className="hidden sm:flex w-10 h-11 items-center justify-center rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-slate-300 text-sm transition-colors"
                  title="Ver Lista PDF en nueva pestaña"
                >
                  👁️
                </button>
              </div>

              {/* Excel por Mesas */}
              <button
                type="button"
                onClick={handleExportExcel}
                className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/30 border border-emerald-400/30 text-left transition-all"
              >
                <span className="text-lg">📊</span>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-emerald-200">Descargar Excel por Mesas (.xlsx)</p>
                  <p className="text-[10px] text-slate-400 truncate">3 hojas: Por Mesa, Alfabética y Resumen</p>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* Guest Drawer Toggle */}
        <button 
          type="button"
          onClick={() => { setShowReportsMenu(false); setIsDrawerOpen(!isDrawerOpen) }}
          className={`pointer-events-auto flex items-center gap-1.5 sm:gap-2 px-3 sm:px-5 h-10 sm:h-12 rounded-2xl shadow-2xl border border-white/10 backdrop-blur-xl transition-all font-semibold text-xs sm:text-sm shrink-0
            ${isDrawerOpen ? 'bg-indigo-600 text-white border-indigo-500' : 'bg-slate-900/90 hover:bg-slate-800 text-slate-200'}`}
        >
          <span>👥</span>
          <span className="hidden sm:inline">Invitados</span>
          {unassignedGuests.length > 0 && <span className="bg-rose-500 text-white px-2 py-0.5 rounded-full text-xs">{unassignedGuests.length}</span>}
        </button>
      </div>

      {/* FLOATING BOTTOM DOCK */}
      <div
        className="absolute left-1/2 -translate-x-1/2 z-40 flex flex-col items-center"
        style={{ bottom: isFullscreen ? 'max(1.25rem, env(safe-area-inset-bottom))' : '1.5rem' }}
      >
        {showAddMenu && (
          <div className="mb-4 bg-slate-900/95 backdrop-blur-2xl p-6 rounded-3xl shadow-2xl border border-white/10 w-[340px] animate-in slide-in-from-bottom-4 fade-in duration-200">
            <h3 className="font-semibold text-white mb-4 flex items-center gap-2 text-sm border-b border-white/10 pb-2">➕ Añadir Elemento</h3>
            
            <form onSubmit={handleAddTable} className="flex flex-col gap-4 mb-6">
              <div className="flex gap-2">
                <input 
                  type="number" placeholder="N°" 
                  value={newTableNumber} onChange={e => setNewTableNumber(e.target.value === '' ? '' : parseInt(e.target.value))}
                  className="bg-black/50 border border-white/10 p-3 rounded-xl text-white outline-none focus:ring-2 focus:ring-indigo-500 w-20 transition-all placeholder-slate-500 text-sm" 
                />
                <input 
                  type="text" placeholder="Nombre (Ej: Novios)" 
                  value={newTableName} onChange={e => setNewTableName(e.target.value)}
                  className="bg-black/50 border border-white/10 p-3 rounded-xl text-white outline-none focus:ring-2 focus:ring-indigo-500 flex-1 transition-all placeholder-slate-500 text-sm" required
                />
              </div>
              <div className="flex gap-2">
                <div className="flex-1">
                  <label className="text-xs text-slate-400 mb-1.5 block ml-1">Sillas</label>
                  <input 
                    type="number" value={newTableCapacity}
                    onChange={e => setNewTableCapacity(e.target.value === '' ? '' : parseInt(e.target.value))}
                    min="1" max="30" required className="bg-black/50 border border-white/10 p-2.5 rounded-xl w-full text-white outline-none focus:ring-2 focus:ring-indigo-500 transition-all text-sm" 
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs text-slate-400 mb-1.5 block ml-1">Forma</label>
                  <select 
                    value={newTableShape} onChange={e => setNewTableShape(e.target.value)}
                    className="bg-black/50 border border-white/10 p-2.5 rounded-xl w-full text-white outline-none focus:ring-2 focus:ring-indigo-500 transition-all text-sm [&>option]:bg-slate-900"
                  >
                    <option value="ROUND">Redonda</option>
                    <option value="SQUARE">Cuadrada</option>
                    <option value="RECTANGULAR">Rectángular</option>
                  </select>
                </div>
              </div>
              <button type="submit" className="bg-indigo-600 hover:bg-indigo-500 text-white p-3 rounded-xl font-semibold transition-all shadow-lg text-sm w-full">Crear Mesa</button>
            </form>

            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => handleAddLayout('ROOM_AREA', 'Salón')} className="bg-white/5 hover:bg-white/10 text-emerald-400 p-3 rounded-xl transition-all text-xs font-medium border border-white/5">+ Paredes</button>
              <button onClick={() => handleAddLayout('DANCE_FLOOR', 'Pista')} className="bg-white/5 hover:bg-white/10 text-blue-400 p-3 rounded-xl transition-all text-xs font-medium border border-white/5">+ Pista</button>
              <button onClick={() => handleAddLayout('STAGE', 'Escenario')} className="col-span-2 bg-white/5 hover:bg-white/10 text-purple-400 p-3 rounded-xl transition-all text-xs font-medium border border-white/5">+ Escenario</button>
            </div>
          </div>
        )}

        <button 
          onClick={() => setShowAddMenu(!showAddMenu)}
          className={`flex items-center justify-center w-14 h-14 rounded-full shadow-[0_0_30px_rgba(0,0,0,0.5)] border border-white/20 backdrop-blur-xl transition-all hover:scale-110 active:scale-95
            ${showAddMenu ? 'bg-rose-600 text-white rotate-45' : 'bg-indigo-600 text-white'}`}
        >
          <span className="text-3xl font-light mb-1">+</span>
        </button>
      </div>

      {/* GUEST DRAWER (RIGHT PANEL) */}
      <div 
        className={`fixed ${isFullscreen ? 'top-0' : 'top-16'} right-0 bottom-0 w-80 max-w-[90vw] bg-slate-900/95 backdrop-blur-2xl border-l border-white/10 shadow-2xl z-[110] transform transition-transform duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] flex flex-col
          ${isDrawerOpen ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="p-5 border-b border-white/10 flex justify-between items-center bg-white/5">
          <h2 className="font-bold text-lg text-white">Invitados</h2>
          <button onClick={() => setIsDrawerOpen(false)} className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center transition-colors">×</button>
        </div>
        
        <div className="p-4 border-b border-white/5 space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Descargar Reportes</p>
          <button
            type="button"
            onClick={() => handleExportMapPDF('download')}
            className="w-full bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/30 text-amber-200 p-2.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5"
          >
            ⬇️ Descargar Croquis (PDF)
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleExportPDF('download')}
              className="bg-purple-600/25 hover:bg-purple-600/40 border border-purple-500/30 text-purple-200 p-2.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5"
            >
              ⬇️ Lista PDF
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="bg-emerald-600/25 hover:bg-emerald-600/40 border border-emerald-500/30 text-emerald-300 p-2.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5"
            >
              ⬇️ Excel
            </button>
          </div>
        </div>

        <div className="p-4 flex-1 flex flex-col min-h-0">
          <input 
            type="text" 
            placeholder="🔍 Buscar invitado..." 
            value={guestSearch}
            onChange={(e) => setGuestSearch(e.target.value)}
            className="bg-black/40 border border-white/10 p-3 rounded-xl text-slate-200 outline-none focus:ring-2 focus:ring-indigo-500 w-full mb-4 text-sm placeholder-slate-500 transition-all"
          />

          <p className="text-xs text-slate-400 mb-3 font-medium uppercase tracking-wider">Sin Asignar ({unassignedGuests.length})</p>

          <div className="flex flex-col gap-2 overflow-y-auto pr-2 pb-20 custom-scrollbar flex-1">
            {unassignedGuests.map(guest => (
              <div 
                key={guest.id} 
                draggable 
                onDragStart={(e) => onDragStartGuest(e, guest.id)}
                className={`p-3 rounded-xl cursor-grab flex items-center gap-3 font-medium shadow-lg transition-all text-sm hover:scale-[1.02] active:scale-[0.98] border border-white/5 backdrop-blur-md
                  ${guest.gender === 'M' ? 'bg-blue-900/30 text-blue-200' : 'bg-pink-900/30 text-pink-200'}`}
              >
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-lg shadow-inner ${guest.gender === 'M' ? 'bg-blue-800/50' : 'bg-pink-800/50'}`}>
                  {guest.gender === 'M' ? '👨' : '👩'}
                </div>
                {guest.name}
              </div>
            ))}
            {unassignedGuests.length === 0 && (
              <div className="flex flex-col items-center justify-center h-32 text-slate-500 gap-2 opacity-60 text-center px-4">
                <span className="text-3xl">✨</span>
                <p className="text-sm font-medium">
                  {initialGuests.filter(g => g.rsvpStatus === 'CONFIRMED').length === 0
                    ? 'Aún no hay invitados confirmados'
                    : 'Todos los confirmados han sido asignados'}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* FULLSCREEN CANVAS */}
      <div 
        ref={containerRef}
        onScroll={() => { if (hoveredTableInfo) setHoveredTableInfo(null) }}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerLeave={handleCanvasPointerUp}
        className={`absolute inset-0 w-full h-full overflow-auto transition-colors duration-500 ${isLightMode ? 'bg-[#f8f9fa]' : 'bg-slate-950'}`}
      >
        <div 
          ref={canvasRef}
          className="relative min-w-[2500px] min-h-[1800px]"
          onDragOver={onDragOverCanvas}
          onDrop={async (e) => {
            e.preventDefault()
            const type = e.dataTransfer.getData('type')
            if (type === 'GUEST') return 
          }}
          style={{ 
            transform: `scale(${zoom})`, 
            transformOrigin: 'top left',
            backgroundImage: isLightMode 
              ? `linear-gradient(rgba(0,0,0,0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(0,0,0,0.05) 1px, transparent 1px)`
              : `linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)`,
            backgroundSize: '40px 40px',
            margin: '25vh 25vw'
          }}
        >
          {/* RENDER ELEMENTS */}
          {initialTables.map(table => {
            const isRect = table.shape === 'RECTANGULAR'
            const geom = getTableGeometry(table.shape, table.capacity, table.guests.length)
            const tableW = geom.width
            const tableH = geom.height
            
            const override = positionOverrides[`TABLE_${table.id}`]
            const xPos = override ? override.x : table.x_position
            const yPos = override ? override.y : table.y_position
            const rot  = override && override.r !== undefined ? override.r : (table.rotation || 0)
            const isRotated90 = (rot % 180) !== 0
            const visualW = isRotated90 ? tableH : tableW
            const visualH = isRotated90 ? tableW : tableH
            const isSelected = selectedItem?.type === 'TABLE' && selectedItem.id === table.id
            const isHovered = hoveredTableInfo?.tableId === table.id
            const isFull = table.guests.length >= table.capacity && table.capacity > 0
            const hasGuests = table.guests.length > 0
            const woodBackground = isLightMode
              ? 'radial-gradient(circle at 30% 25%, rgba(255, 244, 224, 0.45), transparent 65%), repeating-linear-gradient(92deg, rgba(112, 62, 24, 0.08) 0px, rgba(112, 62, 24, 0.08) 2px, transparent 2px, transparent 6px), linear-gradient(145deg, #c99765 0%, #a57143 52%, #7f4f28 100%)'
              : 'radial-gradient(circle at 28% 22%, rgba(214, 162, 108, 0.32), transparent 62%), repeating-linear-gradient(92deg, rgba(255, 226, 186, 0.05) 0px, rgba(255, 226, 186, 0.05) 2px, rgba(32, 14, 4, 0.16) 2px, rgba(32, 14, 4, 0.16) 6px), linear-gradient(145deg, #8f5c34 0%, #6b4122 52%, #4a2a14 100%)'
            const woodBoxShadow = isSelected
              ? 'inset 0 2px 5px rgba(255,232,198,0.35), inset 0 -3px 7px rgba(20,9,2,0.6), 0 0 0 4px rgba(251,191,36,0.35), 0 14px 28px rgba(0,0,0,0.65)'
              : isHovered
                ? 'inset 0 2px 5px rgba(255,232,198,0.35), inset 0 -3px 7px rgba(20,9,2,0.55), 0 0 0 3px rgba(245,158,11,0.28), 0 14px 28px rgba(0,0,0,0.6)'
                : isLightMode
                  ? 'inset 0 2px 4px rgba(255,244,225,0.45), inset 0 -3px 6px rgba(68,36,12,0.38), 0 8px 20px rgba(35,20,10,0.24)'
                  : 'inset 0 2px 4px rgba(255,228,190,0.28), inset 0 -3px 6px rgba(20,9,2,0.58), 0 12px 26px rgba(0,0,0,0.68)'
            
            return (
              <div 
                key={`table-${table.id}`}
                onPointerDown={(e) => handleItemPointerDown(e, 'TABLE', table.id, xPos, yPos)}
                onPointerMove={handleItemPointerMove}
                onPointerUp={handleItemPointerUp}
                onDragOver={onDragOverCanvas}
                onDrop={async (e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  const type = e.dataTransfer.getData('type')
                  const id = parseInt(e.dataTransfer.getData('id'))
                  if (type === 'GUEST') {
                    await onDropGuestOnTable(id, table.id)
                  }
                }}
                style={{ 
                  position: 'absolute', left: `${xPos}px`, top: `${yPos}px`, 
                  width: `${tableW}px`, height: `${tableH}px`, zIndex: isSelected ? 30 : isHovered ? 25 : 20,
                  touchAction: 'none'
                }}
                className="select-none pointer-events-none"
              >
                {/* Rotated Table Surface & Seats */}
                <div
                  ref={(el) => { tableElRefs.current[table.id] = el }}
                  className="w-full h-full relative"
                  style={{ transform: `rotate(${rot}deg)` }}
                  onMouseEnter={() => showTableHoverCard(table.id, null)}
                  onMouseLeave={() => setHoveredTableInfo(prev => (prev?.tableId === table.id ? null : prev))}
                >
                  {/* Realistic Wooden Banquet Table Surface */}
                  <div
                    onClick={(e) => { e.stopPropagation(); setSelectedItem({type: 'TABLE', id: table.id}) }}
                    style={{
                      background: woodBackground,
                      boxShadow: woodBoxShadow
                    }}
                    className={`pointer-events-auto border-2 flex items-center justify-center p-2 cursor-grab absolute inset-0 group transition-all duration-200
                      ${table.shape === 'ROUND' ? 'rounded-full' : 'rounded-2xl'}
                      ${isSelected ? 'border-amber-300' : isHovered ? 'border-amber-400/90' : (isLightMode ? 'border-[#6d4120]' : 'border-[#b88454]/80')}
                    `}
                  >
                    {/* Filete decorativo interior tallado en la madera */}
                    <div
                      className={`absolute inset-[5px] border pointer-events-none ${table.shape === 'ROUND' ? 'rounded-full' : 'rounded-xl'} ${isLightMode ? 'border-amber-100/45' : 'border-amber-200/25'}`}
                    />

                    {/* Etiqueta central con alto contraste sobre la madera */}
                    <div
                      className="text-center pointer-events-none flex flex-col items-center justify-center px-1 relative z-10"
                      style={{
                        transform: `rotate(${-rot}deg)`,
                        width: `${Math.max(58, visualW - 12)}px`
                      }}
                    >
                      {table.number !== null && table.number !== undefined && (
                        <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full mb-0.5 bg-black/45 text-amber-100 border border-amber-200/35 shadow-sm">
                          #{table.number}
                        </span>
                      )}
                      <h3 className="font-bold text-xs truncate w-full text-amber-50 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
                        {table.name}
                      </h3>
                      <span
                        className={`inline-flex items-center gap-1 text-[10px] font-bold mt-1 px-2 py-0.5 rounded-full shadow-sm border
                          ${isFull
                            ? 'bg-emerald-950/75 text-emerald-200 border-emerald-400/40'
                            : hasGuests
                              ? 'bg-amber-950/75 text-amber-200 border-amber-400/40'
                              : 'bg-black/45 text-stone-300 border-white/20'}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${isFull ? 'bg-emerald-400' : hasGuests ? 'bg-amber-400' : 'bg-stone-400'}`} />
                        {table.guests.length}/{table.capacity}
                      </span>
                    </div>
                  </div>
                  
                  {/* Realistic Seats with Wood Backrests */}
                  {renderSeats(table, geom, rot)}
                </div>

                {/* Modern Popover Menu (siempre derecho y debajo de las sillas inferiores) */}
                {isSelected && (
                  <div 
                    className="pointer-events-auto absolute left-1/2 -translate-x-1/2 bg-slate-900/95 backdrop-blur-xl shadow-2xl rounded-2xl border border-white/10 p-2 flex items-center gap-2 z-50 context-menu animate-in zoom-in-95 duration-100"
                    onClick={(e) => e.stopPropagation()}
                    style={{ top: `calc(50% + ${visualH / 2 + geom.seatExtent + 10}px)` }}
                  >
                    <select
                      onChange={async (e) => {
                        const val = e.target.value
                        if (val) await onDropGuestOnTable(parseInt(val), table.id)
                        e.target.value = ""
                      }}
                      className="text-xs border border-white/10 rounded-xl px-2 py-1.5 text-slate-200 bg-black/50 focus:outline-none focus:ring-1 focus:ring-indigo-500 max-w-[120px] cursor-pointer"
                      defaultValue=""
                    >
                      <option value="" disabled>+ Sentar...</option>
                      {unassignedGuests.map(g => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                    </select>

                    {table.guests.length > 0 && (
                      <select
                        onChange={async (e) => {
                          const val = e.target.value
                          if (val) await assignGuestToTable(parseInt(val), null)
                          e.target.value = ""
                        }}
                        className="text-xs border border-white/10 rounded-xl px-2 py-1.5 text-slate-200 bg-black/50 focus:outline-none focus:ring-1 focus:ring-rose-500 max-w-[120px] cursor-pointer"
                        defaultValue=""
                      >
                        <option value="" disabled>- Quitar...</option>
                        {table.guests.map(g => (
                          <option key={g.id} value={g.id}>{g.name}</option>
                        ))}
                      </select>
                    )}

                    {isRect && (
                      <button 
                        onClick={(e) => {
                          e.stopPropagation()
                          const newRot = (rot + 90) % 360
                          setPositionOverrides(prev => ({...prev, [`TABLE_${table.id}`]: { ...prev[`TABLE_${table.id}`], x: xPos, y: yPos, r: newRot}}))
                          updateTableRotation(table.id, newRot)
                        }}
                        className="w-8 h-8 bg-white/5 hover:bg-white/10 text-white rounded-xl flex items-center justify-center text-sm transition-colors"
                        title="Rotar 90°"
                      >
                        ↻
                      </button>
                    )}

                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        openEditTableModal(table)
                      }}
                      className="w-8 h-8 bg-indigo-500/20 hover:bg-indigo-500/40 text-indigo-300 rounded-xl flex items-center justify-center transition-colors"
                      title="Editar Mesa (Número, Nombre, Capacidad, Forma)"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                      </svg>
                    </button>

                    <div className="w-px h-6 bg-white/10 mx-1"></div>

                    <button 
                      onClick={(e) => { e.stopPropagation(); if(confirm('¿Seguro que quieres borrar esta mesa?')) deleteTable(table.id) }}
                      className="w-8 h-8 bg-rose-500/20 hover:bg-rose-500/40 text-rose-400 rounded-xl flex items-center justify-center text-lg transition-colors"
                      title="Borrar Mesa"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>
            )
          })}

          {initialLayout.map(layout => {
            const isSelected = selectedItem?.type === 'LAYOUT' && selectedItem.id === layout.id
            const override = positionOverrides[`LAYOUT_${layout.id}`]
            const xPos = override ? override.x : layout.x_position
            const yPos = override ? override.y : layout.y_position
            const rot  = override && override.r !== undefined ? override.r : (layout.rotation || 0)
            
            return (
              <div
                key={`layout-${layout.id}`}
                onPointerDown={(e) => handleItemPointerDown(e, 'LAYOUT', layout.id, xPos, yPos)}
                onPointerMove={handleItemPointerMove}
                onPointerUp={handleItemPointerUp}
                style={{ 
                  position: 'absolute', left: `${xPos}px`, top: `${yPos}px`, 
                  width: `${layout.width}px`, height: `${layout.height}px`,
                  zIndex: layout.type === 'ROOM_AREA' ? 5 : 10,
                  transform: `rotate(${rot}deg)`,
                  touchAction: 'none'
                }}
                onClick={(e) => { e.stopPropagation(); setSelectedItem({type: 'LAYOUT', id: layout.id}) }}
                className={`rounded-3xl flex flex-col items-center justify-center cursor-move transition-all group select-none backdrop-blur-sm
                  ${layout.type === 'DANCE_FLOOR' ? (isLightMode ? 'border-2 border-indigo-400 bg-indigo-100/50' : 'border-2 border-indigo-500/50 bg-indigo-500/10') : ''}
                  ${layout.type === 'STAGE' ? (isLightMode ? 'border-2 border-purple-400 bg-purple-100/50' : 'border-2 border-purple-500/50 bg-purple-500/10') : ''}
                  ${layout.type === 'ROOM_AREA' ? (isLightMode ? 'border-4 border-dashed border-emerald-400 bg-emerald-100/30' : 'border-4 border-dashed border-emerald-500/30 bg-emerald-500/5') : ''}
                  ${isSelected ? (isLightMode ? 'shadow-[0_0_0_4px_rgba(0,0,0,0.1)] border-slate-800' : 'shadow-[0_0_0_4px_rgba(255,255,255,0.1)] border-white') : (isLightMode ? 'hover:bg-black/5' : 'hover:bg-white/5')}
                `}
              >
                <div className="text-center pointer-events-none">
                  <span className={`font-bold uppercase tracking-[0.2em] 
                    ${layout.type === 'DANCE_FLOOR' ? (isLightMode ? 'text-indigo-600 text-lg' : 'text-indigo-400 text-lg') : ''}
                    ${layout.type === 'STAGE' ? (isLightMode ? 'text-purple-600 text-lg' : 'text-purple-400 text-lg') : ''}
                    ${layout.type === 'ROOM_AREA' ? (isLightMode ? 'text-emerald-500/50 text-3xl' : 'text-emerald-500/30 text-3xl') : ''}
                  `}>
                    {layout.name}
                  </span>
                </div>
                
                {isSelected && (
                  <div 
                    className="absolute -bottom-14 left-1/2 transform -translate-x-1/2 bg-slate-900/95 backdrop-blur-xl shadow-2xl rounded-2xl border border-white/10 p-2 flex items-center gap-1 z-40 context-menu animate-in zoom-in-95 duration-100"
                    onClick={(e) => e.stopPropagation()}
                    style={{ transform: `translate(-50%, 0) rotate(${-rot}deg)` }}
                  >
                    <span className="text-[10px] font-bold text-slate-400 uppercase mr-2 ml-1">Escalar</span>
                    <button onClick={(e) => { e.stopPropagation(); handleResize(layout.id, layout.width, layout.height, 50, 0) }} className="w-8 h-8 bg-white/5 hover:bg-white/10 rounded-lg text-xs font-bold text-slate-300">↔+</button>
                    <button onClick={(e) => { e.stopPropagation(); handleResize(layout.id, layout.width, layout.height, -50, 0) }} className="w-8 h-8 bg-white/5 hover:bg-white/10 rounded-lg text-xs font-bold text-slate-300">↔-</button>
                    <button onClick={(e) => { e.stopPropagation(); handleResize(layout.id, layout.width, layout.height, 0, 50) }} className="w-8 h-8 bg-white/5 hover:bg-white/10 rounded-lg text-xs font-bold text-slate-300">↕+</button>
                    <button onClick={(e) => { e.stopPropagation(); handleResize(layout.id, layout.width, layout.height, 0, -50) }} className="w-8 h-8 bg-white/5 hover:bg-white/10 rounded-lg text-xs font-bold text-slate-300">↕-</button>
                    
                    <div className="w-px h-6 bg-white/10 mx-1"></div>
                    
                    <button 
                      onClick={(e) => {
                        e.stopPropagation()
                        const newRot = (rot + 90) % 360
                        setPositionOverrides(prev => ({...prev, [`LAYOUT_${layout.id}`]: { ...prev[`LAYOUT_${layout.id}`], x: xPos, y: yPos, r: newRot}}))
                        updateLayoutElementRotation(layout.id, newRot)
                      }}
                      className="w-8 h-8 bg-white/5 hover:bg-white/10 rounded-lg text-xs font-bold text-slate-300 flex items-center justify-center"
                      title="Rotar 90°"
                    >
                      ↻
                    </button>

                    <button 
                      onClick={(e) => { e.stopPropagation(); if(confirm('¿Seguro que quieres borrar este elemento?')) deleteLayoutElement(layout.id) }}
                      className="ml-1 w-8 h-8 bg-rose-500/20 hover:bg-rose-500/40 text-rose-400 rounded-lg flex items-center justify-center text-lg transition-colors"
                      title="Borrar Elemento"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
      
      {/* FLOATING HOVER CARD: LISTADO DE INVITADOS DE LA MESA */}
      {(() => {
        if (!hoveredTableInfo || dragRef.current || isPanning || editingTable) return null
        const hoveredTable = initialTables.find(t => t.id === hoveredTableInfo.tableId)
        if (!hoveredTable) return null

        const wrapperW = wrapperRef.current?.clientWidth || 1200
        const wrapperH = wrapperRef.current?.clientHeight || 800
        const guests = hoveredTable.guests
        const isTwoCols = guests.length > 9
        const cardW = isTwoCols ? 360 : 272
        const rowsCount = Math.max(1, Math.ceil(guests.length / (isTwoCols ? 2 : 1)))
        const estH = Math.min(430, 126 + rowsCount * 26)

        const { left, right, top, bottom } = hoveredTableInfo.rect
        const centerY = (top + bottom) / 2
        const gap = Math.round(36 * zoom) + 14

        let cardLeft = right + gap
        if (cardLeft + cardW > wrapperW - 14) {
          cardLeft = left - cardW - gap
        }
        if (cardLeft < 14) {
          cardLeft = Math.max(14, Math.min(wrapperW - cardW - 14, (left + right) / 2 - cardW / 2))
        }

        const cardTop = Math.max(72, Math.min(wrapperH - estH - 14, centerY - estH / 2))

        const seated = guests.length
        const freeSeats = Math.max(0, hoveredTable.capacity - seated)
        const pct = hoveredTable.capacity > 0 ? Math.min(100, Math.round((seated / hoveredTable.capacity) * 100)) : 0
        const menCount = guests.filter(g => g.gender === 'M').length
        const womenCount = guests.filter(g => g.gender === 'F').length
        const isFull = seated >= hoveredTable.capacity && hoveredTable.capacity > 0

        return (
          <div
            style={{
              position: 'absolute',
              left: `${cardLeft}px`,
              top: `${cardTop}px`,
              width: `${cardW}px`
            }}
            className="pointer-events-none z-[65] rounded-2xl border border-amber-400/30 bg-slate-900/95 backdrop-blur-2xl shadow-[0_20px_50px_rgba(0,0,0,0.75)] overflow-hidden animate-in fade-in zoom-in-95 duration-150"
          >
            {/* Encabezado con acento madera/dorado */}
            <div
              className="px-4 py-3 border-b border-white/10"
              style={{
                background: 'linear-gradient(135deg, rgba(139, 90, 52, 0.45) 0%, rgba(30, 27, 46, 0.92) 100%)'
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {hoveredTable.number !== null && hoveredTable.number !== undefined && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/25 border border-amber-300/40 text-amber-200 text-[11px] font-extrabold shrink-0">
                        Mesa #{hoveredTable.number}
                      </span>
                    )}
                    <span className="text-[10px] uppercase tracking-wider text-slate-300/80 font-semibold">
                      {getShapeLabel(hoveredTable.shape)}
                    </span>
                  </div>
                  <h4 className="text-sm font-bold text-white truncate mt-1">
                    {hoveredTable.name}
                  </h4>
                </div>

                <span
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-bold shrink-0 border
                    ${isFull
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/35'
                      : seated > 0
                        ? 'bg-amber-500/20 text-amber-200 border-amber-400/35'
                        : 'bg-slate-700/60 text-slate-300 border-white/10'}`}
                >
                  {isFull ? 'LLENA' : freeSeats === 1 ? '1 libre' : `${freeSeats} libres`}
                </span>
              </div>

              {/* Barra de ocupación + resumen H/M */}
              <div className="mt-2.5 space-y-1.5">
                <div className="w-full h-1.5 rounded-full bg-black/40 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${isFull ? 'bg-emerald-400' : 'bg-amber-400'}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-300">
                  <span>
                    <strong className="text-white">{seated}</strong> / {hoveredTable.capacity} lugares ocupados ({pct}%)
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="text-indigo-300 font-semibold">👨 {menCount}</span>
                    <span className="text-pink-300 font-semibold">👩 {womenCount}</span>
                  </span>
                </div>
              </div>
            </div>

            {/* Listado de invitados sentados */}
            <div className="p-3.5 max-h-[260px] overflow-hidden">
              {guests.length === 0 ? (
                <div className="py-4 text-center text-xs text-slate-400 italic">
                  Aún no hay invitados asignados en esta mesa.
                </div>
              ) : (
                <div className={`grid ${isTwoCols ? 'grid-cols-2 gap-x-2.5 gap-y-1' : 'grid-cols-1 gap-1'}`}>
                  {guests.map((g, idx) => {
                    const isHighlighted = hoveredTableInfo.hoveredGuestId === g.id
                    return (
                      <div
                        key={g.id}
                        className={`flex items-center gap-2 px-2 py-1 rounded-lg text-xs transition-colors
                          ${isHighlighted
                            ? 'bg-amber-500/25 border border-amber-400/45 text-amber-100 font-bold'
                            : 'bg-white/[0.03] text-slate-200'}`}
                      >
                        <span className="text-[10px] font-bold text-slate-400 w-4 text-right shrink-0">
                          {idx + 1}.
                        </span>
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${g.gender === 'M' ? 'bg-indigo-400' : 'bg-pink-400'}`}
                        />
                        <span className="truncate">{g.name}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Pie informativo */}
            <div className="px-3.5 py-2 bg-black/35 border-t border-white/5 flex items-center justify-between text-[10px] text-slate-400">
              <span>
                {freeSeats > 0
                  ? `Quedan ${freeSeats} ${freeSeats === 1 ? 'lugar disponible' : 'lugares disponibles'}`
                  : 'Mesa al 100% de su capacidad'}
              </span>
              <span className="text-amber-300/80 font-medium">Clic para administrar</span>
            </div>
          </div>
        )
      })()}

      {/* EDIT TABLE MODAL */}
      {editingTable && (
        <div
          className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setEditingTable(null)}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div
            className="w-full max-w-md bg-slate-900/95 border border-white/15 rounded-3xl shadow-2xl p-6 text-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-white/10 pb-4 mb-5">
              <div>
                <h3 className="text-xl font-bold text-white flex items-center gap-2">
                  <span>Editar Mesa</span>
                  {editingTable.number !== null && editingTable.number !== undefined && (
                    <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                      #{editingTable.number}
                    </span>
                  )}
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Invitados sentados actualmente: <strong className="text-slate-200">{editingTable.guests.length}</strong> de {editingTable.capacity}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingTable(null)}
                className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-slate-400 hover:text-white text-xl transition-colors"
                aria-label="Cerrar"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleSaveTableEdit} className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-400 mb-1.5 block ml-1">N° de Mesa</label>
                  <input
                    type="number"
                    placeholder="Ej: 4"
                    value={editTableNumber}
                    onChange={(e) => setEditTableNumber(e.target.value === '' ? '' : parseInt(e.target.value, 10))}
                    className="bg-black/50 border border-white/10 p-3 rounded-xl text-white outline-none focus:ring-2 focus:ring-indigo-500 w-full transition-all placeholder-slate-500 text-sm"
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-xs font-medium text-slate-400 mb-1.5 block ml-1">Nombre de la Mesa</label>
                  <input
                    type="text"
                    placeholder="Ej: Familia Novio"
                    value={editTableName}
                    onChange={(e) => setEditTableName(e.target.value)}
                    required
                    className="bg-black/50 border border-white/10 p-3 rounded-xl text-white outline-none focus:ring-2 focus:ring-indigo-500 w-full transition-all placeholder-slate-500 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-400 mb-1.5 block ml-1">Máx. Invitados (Sillas)</label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const minCap = Math.max(1, editingTable.guests.length)
                        const current = typeof editTableCapacity === 'number' ? editTableCapacity : minCap
                        setEditTableCapacity(Math.max(minCap, current - 1))
                      }}
                      className="w-10 h-11 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-bold text-lg flex items-center justify-center transition-colors shrink-0"
                    >
                      -
                    </button>
                    <input
                      type="number"
                      min={Math.max(1, editingTable.guests.length)}
                      max={30}
                      required
                      value={editTableCapacity}
                      onChange={(e) => setEditTableCapacity(e.target.value === '' ? '' : parseInt(e.target.value, 10))}
                      className="bg-black/50 border border-white/10 p-2.5 rounded-xl w-full text-center text-white font-bold outline-none focus:ring-2 focus:ring-indigo-500 transition-all text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const current = typeof editTableCapacity === 'number' ? editTableCapacity : editingTable.capacity
                        setEditTableCapacity(Math.min(30, current + 1))
                      }}
                      className="w-10 h-11 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-bold text-lg flex items-center justify-center transition-colors shrink-0"
                    >
                      +
                    </button>
                  </div>
                  {editingTable.guests.length > 0 && (
                    <p className="text-[11px] text-slate-400 mt-1 ml-1">
                      Mínimo {editingTable.guests.length} (ya sentados)
                    </p>
                  )}
                </div>

                <div>
                  <label className="text-xs font-medium text-slate-400 mb-1.5 block ml-1">Forma</label>
                  <select
                    value={editTableShape}
                    onChange={(e) => setEditTableShape(e.target.value)}
                    className="bg-black/50 border border-white/10 p-3 rounded-xl w-full text-white outline-none focus:ring-2 focus:ring-indigo-500 transition-all text-sm [&>option]:bg-slate-900"
                  >
                    <option value="ROUND">Redonda</option>
                    <option value="SQUARE">Cuadrada</option>
                    <option value="RECTANGULAR">Rectangular</option>
                  </select>
                </div>
              </div>

              {editTableError && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium">
                  {editTableError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setEditingTable(null)}
                  className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-sm font-medium transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingTable}
                  className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-semibold shadow-lg transition-all"
                >
                  {isSavingTable ? 'Guardando...' : 'Guardar Cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Global styles for custom scrollbar within this module */}
      <style dangerouslySetInnerHTML={{__html: `
        .custom-scrollbar::-webkit-scrollbar {
          width: 6px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: rgba(255, 255, 255, 0.02);
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.1);
          border-radius: 10px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 255, 255, 0.2);
        }
      `}} />
    </div>
  )
}
