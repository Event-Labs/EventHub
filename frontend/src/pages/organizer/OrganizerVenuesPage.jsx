import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Armchair, Building2, ChevronLeft, ChevronRight, ExternalLink, Eye, Layers, MapPin, Pencil, Search, Trash2, X } from 'lucide-react'
import { ConfirmModal, OrganizerPage } from './OrganizerComponents.jsx'
import {
  createVenue,
  deleteVenue,
  getVenues,
  getVenueSeatMaps,
  updateVenue,
} from '@/services/organizerVenues.js'
import { parseOpenCageAddress, reverseGeocode, searchAddress, forwardGeocode } from '@/services/opencage.js'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { getPaginationItems } from '@/utils/pagination.js'

const DEFAULT_CENTER = { lat: 21.0285, lng: 105.8542 }

const markerIcon = L.icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
})

const EMPTY_FORM = {
  name: '',
  address_line: '',
  city: '',
  district: '',
  ward: '',
  country: 'Vietnam',
  latitude: null,
  longitude: null,
  description: '',
}

function isValidCoordinate(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value))
}

function buildAddressQuery(form) {
  return [form.address_line, form.ward, form.district, form.city, form.country]
    .filter(Boolean)
    .join(', ')
}

export function VenueFormModal({ open, editVenue, initialValues = null, onClose, onSaved }) {
  const toast = useToast()
  const isEditMode = Boolean(editVenue?.id)
  const mapRef = useRef(null)
  const mapInstance = useRef(null)
  const markerInstance = useRef(null)
  const searchTimer = useRef(null)
  const skipSearch = useRef(false)
  const addressContainerRef = useRef(null)
  const isAddressFocusedRef = useRef(false)
  const userEditedAddressRef = useRef(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [suggestions, setSuggestions] = useState([])
  const [searching, setSearching] = useState(false)
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [geocoding, setGeocoding] = useState(false)

  const applyGeocode = useCallback((result, lat, lng, options = {}) => {
    const parsed = parseOpenCageAddress(result)
    setForm((f) => ({
      ...f,
      address_line: options.preserveAddressLine ? f.address_line : parsed.address_line || f.address_line,
      city: parsed.city || f.city,
      district: parsed.district || f.district,
      ward: parsed.ward || f.ward,
      country: parsed.country || f.country,
      latitude: lat,
      longitude: lng,
    }))
  }, [])

  const moveMarker = useCallback((lat, lng, pan = true) => {
    if (!markerInstance.current || !mapInstance.current) return
    markerInstance.current.setLatLng([lat, lng])
    if (pan) mapInstance.current.panTo([lat, lng])
  }, [])

  useEffect(() => {
    if (!open) return
    const source = editVenue || initialValues
    setForm(
      source
        ? {
          name: source.name || '',
          address_line: source.address_line || '',
          city: source.city || '',
          district: source.district || '',
          ward: source.ward || '',
          country: source.country || 'Vietnam',
          latitude: source.latitude ?? null,
          longitude: source.longitude ?? null,
          description: source.description || '',
        }
        : { ...EMPTY_FORM },
    )
    setSuggestions([])
    setShowSuggestions(false)
    setError('')
    skipSearch.current = true
    userEditedAddressRef.current = false
    isAddressFocusedRef.current = false
  }, [open, editVenue, initialValues])

  const initialLat = editVenue?.latitude ?? initialValues?.latitude
  const initialLng = editVenue?.longitude ?? initialValues?.longitude

  useEffect(() => {
    if (!open || !mapRef.current) return

    const lat = Number(initialLat ?? DEFAULT_CENTER.lat)
    const lng = Number(initialLng ?? DEFAULT_CENTER.lng)

    const map = L.map(mapRef.current, { zoomControl: true }).setView([lat, lng], 16)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map)

    const marker = L.marker([lat, lng], { draggable: true, icon: markerIcon }).addTo(map)
    mapInstance.current = map
    markerInstance.current = marker

    async function updateLocationFromCoords(lat, lng, shouldPan = false) {
      marker.setLatLng([lat, lng])
      if (shouldPan) map.panTo([lat, lng])
      setGeocoding(true)
      try {
        const result = await reverseGeocode(lat, lng)
        if (result) {
          skipSearch.current = true
          userEditedAddressRef.current = false
          applyGeocode(result, lat, lng)
        } else {
          setForm((f) => ({ ...f, latitude: lat, longitude: lng }))
        }
      } catch (err) {
        console.error(err)
        setForm((f) => ({ ...f, latitude: lat, longitude: lng }))
      } finally {
        setGeocoding(false)
      }
    }

    marker.on('dragend', () => {
      const { lat, lng } = marker.getLatLng()
      updateLocationFromCoords(lat, lng)
    })

    map.on('click', (e) => {
      const { lat, lng } = e.latlng
      updateLocationFromCoords(lat, lng, true)
    })

    const resizeTimer = setTimeout(() => map.invalidateSize(), 150)

    return () => {
      clearTimeout(resizeTimer)
      map.remove()
      mapInstance.current = null
      markerInstance.current = null
    }
  }, [open, editVenue?.id, initialLat, initialLng, applyGeocode])

  useEffect(() => {
    if (!open || form.latitude == null || form.longitude == null) return
    moveMarker(Number(form.latitude), Number(form.longitude), false)
  }, [open, form.latitude, form.longitude, moveMarker])

  useEffect(() => {
    if (!showSuggestions) return undefined
    const handlePointerDown = (event) => {
      if (!addressContainerRef.current?.contains(event.target)) {
        isAddressFocusedRef.current = false
        setShowSuggestions(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [showSuggestions])

  useEffect(() => {
    if (!open || !userEditedAddressRef.current) return undefined

    if (skipSearch.current) {
      skipSearch.current = false
      return undefined
    }

    const query = form.address_line.trim()
    if (query.length < 3) {
      setSuggestions([])
      setShowSuggestions(false)
      setSearching(false)
      return undefined
    }

    setSearching(true)
    clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(async () => {
      try {
        const center = mapInstance.current?.getCenter()
        const results = await searchAddress(query, {
          lat: center?.lat,
          lng: center?.lng,
        })
        setSuggestions(results)
        setShowSuggestions(results.length > 0 && isAddressFocusedRef.current)
      } catch (err) {
        console.error(err)
        setSuggestions([])
        setShowSuggestions(false)
      } finally {
        setSearching(false)
      }
    }, 400)

    return () => clearTimeout(searchTimer.current)
  }, [open, form.address_line])

  function selectSuggestion(item) {
    const lat = Number(item.geometry?.lat)
    const lng = Number(item.geometry?.lng)
    skipSearch.current = true
    userEditedAddressRef.current = false
    applyGeocode(item, lat, lng)
    moveMarker(lat, lng, true)
    setSuggestions([])
    setShowSuggestions(false)
  }

  async function geocodeFormAddress(payload) {
    const textAddress = buildAddressQuery(payload)
    const results = await forwardGeocode(textAddress, { limit: 1 })
    const result = results[0]
    if (!result) {
      throw new Error('Không tìm thấy tọa độ cho địa chỉ này. Vui lòng nhập địa chỉ cụ thể hơn hoặc chọn trực tiếp trên bản đồ.')
    }

    const lat = Number(result.geometry?.lat)
    const lng = Number(result.geometry?.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new Error('Không lấy được tọa độ hợp lệ từ địa chỉ này.')
    }

    const parsed = parseOpenCageAddress(result)
    skipSearch.current = true
    userEditedAddressRef.current = false

    // Check if the result is a low confidence / broad fallback (e.g. state or country instead of street)
    // OpenCage confidence: 10 is exact, 1 is large area. We can just use the geometry.
    applyGeocode(result, lat, lng, { preserveAddressLine: true })
    moveMarker(lat, lng)

    return {
      ...payload,
      city: payload.city || parsed.city,
      district: payload.district || parsed.district,
      ward: payload.ward || parsed.ward,
      country: payload.country || parsed.country || 'Vietnam',
      latitude: lat,
      longitude: lng,
    }
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!form.name.trim()) {
      const message = 'Vui lòng nhập tên địa điểm.'
      setError(message)
      toast.error(message)
      return
    }
    if (!form.address_line.trim()) {
      const message = 'Vui lòng nhập địa chỉ.'
      setError(message)
      toast.error(message)
      return
    }

    setSaving(true)
    setError('')
    try {
      let payload = {
        ...form,
        name: form.name.trim(),
        address_line: form.address_line.trim(),
        country: form.country || 'Vietnam',
      }

      if (!isValidCoordinate(payload.latitude) || !isValidCoordinate(payload.longitude)) {
        setGeocoding(true)
        payload = await geocodeFormAddress(payload)
      } else {
        payload = {
          ...payload,
          latitude: Number(payload.latitude),
          longitude: Number(payload.longitude),
        }
      }

      let savedVenue = null
      if (isEditMode) {
        savedVenue = await updateVenue(editVenue.id, payload)
      } else {
        savedVenue = await createVenue(payload)
      }
      onSaved(savedVenue)
      onClose()
    } catch (err) {
      console.error(err)
      const message = getApiMessage(err, 'Không thể lưu địa điểm.')
      setError(message)
      toast.error(message)
    } finally {
      setSaving(false)
      setGeocoding(false)
    }
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="flex max-h-[90vh] w-full max-w-[800px] flex-col overflow-hidden rounded-2xl bg-[#0b1329] border border-white/15 shadow-2xl shadow-black/90 text-white">
        <div className="flex items-center justify-between border-b border-white/10 bg-[#111c3a] px-6 py-4">
          <h2 className="text-xl font-black text-white">
            {isEditMode ? 'Sửa địa điểm' : 'Thêm địa điểm'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-slate-300 hover:bg-white/10 hover:text-white transition-colors"
            title="Đóng"
          >
            <X className="size-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="grid flex-1 grid-cols-1 overflow-y-auto md:grid-cols-2">
            <div className="space-y-3 border-b border-border-soft/20 p-5 md:border-b-0 md:border-r">
              <div>
                <label className="mb-1 block text-xs font-bold text-white">
                  Tên địa điểm <span className="text-red-500">*</span>
                </label>
                <input
                  className="h-10 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3 text-sm text-content outline-none focus:border-primary"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
              <div className="text-xs text-muted mt-1 mb-2 leading-relaxed">
                <span className="font-medium text-warning">Mẹo:</span> Nếu không tìm thấy số nhà chính xác, hãy chọn tên đường/phường gần nhất từ danh sách gợi ý (hoặc kéo marker trên bản đồ), sau đó <strong className="text-secondary">bổ sung số nhà</strong> vào ô địa chỉ.
              </div>
              <div ref={addressContainerRef} className="relative">
                <label className="mb-1 block text-xs font-bold text-white">
                  Địa chỉ <span className="text-red-500">*</span>
                </label>
                <input
                  className="h-10 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3 text-sm text-content outline-none focus:border-primary placeholder:text-muted"
                  value={form.address_line}
                  onChange={(e) => {
                    userEditedAddressRef.current = true
                    setForm((f) => ({
                      ...f,
                      address_line: e.target.value,
                      latitude: null,
                      longitude: null,
                    }))
                  }}
                  onFocus={() => {
                    isAddressFocusedRef.current = true
                    if (suggestions.length) setShowSuggestions(true)
                  }}
                  onBlur={() => {
                    isAddressFocusedRef.current = false
                    setTimeout(() => setShowSuggestions(false), 150)
                  }}
                  placeholder="Nhập địa chỉ để tìm kiếm..."
                  autoComplete="off"
                />
                {searching && (
                  <span className="absolute right-3 top-9 text-xs text-muted">Đang tìm...</span>
                )}
                {showSuggestions && suggestions.length > 0 && (
                  <ul className="absolute left-0 right-0 z-50 mt-1.5 max-h-56 w-full overflow-y-auto rounded-xl border border-white/20 bg-[#0d162e] shadow-2xl shadow-black/95 divide-y divide-white/10">
                    {suggestions.map((item, idx) => (
                      <li key={idx}>
                        <button
                          type="button"
                          className="flex items-start gap-2.5 w-full px-3.5 py-2.5 text-left text-sm text-slate-100 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => selectSuggestion(item)}
                        >
                          <MapPin className="size-4 text-primary shrink-0 mt-0.5" />
                          <span className="line-clamp-2 leading-snug">{item.formatted}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-white">
                  Thành phố <span className="text-red-500">*</span>
                </label>
                <input
                  className="h-10 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3 text-sm text-content outline-none focus:border-primary"
                  value={form.city}
                  onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-white">Quận/Huyện</label>
                  <input
                    className="h-10 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3 text-sm text-content outline-none focus:border-primary"
                    value={form.district}
                    onChange={(e) => setForm((f) => ({ ...f, district: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-white">Phường/Xã</label>
                  <input
                    className="h-10 w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3 text-sm text-content outline-none focus:border-primary"
                    value={form.ward}
                    onChange={(e) => setForm((f) => ({ ...f, ward: e.target.value }))}
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-white">Mô tả</label>
                <textarea
                  rows={3}
                  className="w-full rounded-xl border border-border-soft/40 bg-panel-soft px-3 py-2 text-sm text-content outline-none focus:border-primary"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                />
              </div>
            </div>
            <div className="p-5">
              <p className="mb-2 text-xs font-bold text-white">Bản đồ</p>
              <div ref={mapRef} className="z-0 h-[380px] w-full cursor-crosshair rounded-xl border border-border-soft/30 overflow-hidden" />
              <p className="mt-2 text-xs text-muted">
                Nhập địa chỉ để tự lấy tọa độ. Có thể click bản đồ hoặc kéo marker để chỉnh lại.
              </p>
              {geocoding && (
                <p className="mt-1 text-xs font-medium text-tertiary">Đang lấy tọa độ...</p>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-3 border-t border-border-soft/20 px-5 py-4 bg-panel-soft/30">
            <button type="submit" disabled={saving} className="org-btn-primary">
              {saving ? 'Đang lưu...' : isEditMode ? 'Lưu thay đổi' : 'Tạo địa điểm'}
            </button>
            <button type="button" onClick={onClose} className="org-btn-secondary">
              Hủy
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function VenueDetailModal({ open, venue, onClose, onEdit }) {
  const mapRef = useRef(null)
  const [seatMaps, setSeatMaps] = useState([])
  const [loadingSeatMaps, setLoadingSeatMaps] = useState(false)

  useEffect(() => {
    if (!open || !venue) return
    let isMounted = true
    setLoadingSeatMaps(true)
    getVenueSeatMaps(venue.id)
      .then((data) => {
        if (isMounted) setSeatMaps(data || [])
      })
      .catch((err) => {
        console.error('Failed to load venue seat maps:', err)
        if (isMounted) setSeatMaps([])
      })
      .finally(() => {
        if (isMounted) setLoadingSeatMaps(false)
      })

    return () => {
      isMounted = false
    }
  }, [open, venue])

  useEffect(() => {
    if (!open || !venue || !mapRef.current) return

    const hasCoords = isValidCoordinate(venue.latitude) && isValidCoordinate(venue.longitude)
    const lat = hasCoords ? Number(venue.latitude) : DEFAULT_CENTER.lat
    const lng = hasCoords ? Number(venue.longitude) : DEFAULT_CENTER.lng

    const map = L.map(mapRef.current, { zoomControl: true }).setView([lat, lng], hasCoords ? 16 : 12)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(map)

    if (hasCoords) {
      const marker = L.marker([lat, lng], { icon: markerIcon }).addTo(map)
      marker.bindPopup(`<b>${venue.name}</b><br/>${venue.address_line || ''}`).openPopup()
    }

    const resizeTimer = setTimeout(() => map.invalidateSize(), 150)

    return () => {
      clearTimeout(resizeTimer)
      map.remove()
    }
  }, [open, venue])

  if (!open || !venue) return null

  const fullAddress = [venue.address_line, venue.ward, venue.district, venue.city, venue.country]
    .filter(Boolean)
    .join(', ')

  const maxCap = venue.max_seats || venue.total_seats || 0
  const googleMapsUrl = isValidCoordinate(venue.latitude) && isValidCoordinate(venue.longitude)
    ? `https://www.google.com/maps/search/?api=1&query=${venue.latitude},${venue.longitude}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress)}`

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="relative flex max-h-[90vh] w-full max-w-[920px] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0b1329] text-white shadow-2xl shadow-black/90 [html.light_&]:border-[#C99A47]/30 [html.light_&]:bg-white [html.light_&]:text-[#0D1B2A]">
        <div className="h-[2px] w-full shrink-0 bg-gradient-to-r from-transparent via-[#E6C17A]/55 to-transparent" />

        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-white/10 bg-[#111c3a] px-6 py-4 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50/90">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#E6C17A]/35 bg-[#C99A47]/15 text-[#E6C17A] shadow-[0_0_14px_rgba(201,154,71,0.22)] [html.light_&]:border-[#C99A47]/40 [html.light_&]:bg-[#C99A47]/10 [html.light_&]:text-[#9A6B20]">
              <MapPin className="size-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-lg sm:text-xl font-black text-white [html.light_&]:text-[#0D1B2A]" title={venue.name}>
                {venue.name}
              </h2>
              <p className="text-xs text-slate-300 [html.light_&]:text-slate-600">Chi tiết địa điểm tổ chức</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-xl p-2 text-slate-300 transition-colors hover:bg-white/10 hover:text-white [html.light_&]:text-slate-500 [html.light_&]:hover:bg-slate-200/70 [html.light_&]:hover:text-[#0D1B2A]"
            title="Đóng"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 custom-scrollbar">
          {/* Quick Stats Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="flex items-center gap-3.5 rounded-xl border border-white/10 bg-[#111b36]/80 px-4 py-3 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-[#E6C17A]/25 bg-[#C99A47]/15 text-[#E6C17A] [html.light_&]:border-[#C99A47]/35 [html.light_&]:text-[#9A6B20]">
                <Armchair className="size-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-400 [html.light_&]:text-slate-500">Sức chứa tối đa</p>
                <p className="text-lg font-extrabold leading-tight text-white [html.light_&]:text-[#0D1B2A]">
                  {maxCap} <span className="text-xs font-medium text-slate-400 [html.light_&]:text-slate-500">ghế</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3.5 rounded-xl border border-white/10 bg-[#111b36]/80 px-4 py-3 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-[#E6C17A]/25 bg-[#C99A47]/15 text-[#E6C17A] [html.light_&]:border-[#C99A47]/35 [html.light_&]:text-[#9A6B20]">
                <Layers className="size-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-400 [html.light_&]:text-slate-500">Số sơ đồ ghế</p>
                <p className="text-lg font-extrabold leading-tight text-white [html.light_&]:text-[#0D1B2A]">
                  {venue.seat_map_count || 0} <span className="text-xs font-medium text-slate-400 [html.light_&]:text-slate-500">sơ đồ</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3.5 rounded-xl border border-white/10 bg-[#111b36]/80 px-4 py-3 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-[#E6C17A]/25 bg-[#C99A47]/15 text-[#E6C17A] [html.light_&]:border-[#C99A47]/35 [html.light_&]:text-[#9A6B20]">
                <Building2 className="size-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-400 [html.light_&]:text-slate-500">Khu vực</p>
                <p className="truncate text-base font-extrabold leading-tight text-white [html.light_&]:text-[#0D1B2A]" title={venue.city || venue.country || 'Việt Nam'}>
                  {venue.city || venue.country || 'Việt Nam'}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left Col: Info & Description */}
            <div className="lg:col-span-6 space-y-4">
              <div>
                <h4 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-slate-200 [html.light_&]:text-[#0D1B2A]">
                  Địa chỉ &amp; Tọa độ
                </h4>
                <div className="rounded-xl border border-white/10 bg-[#101a36]/75 p-4 space-y-3 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50/80">
                  <div>
                    <span className="mb-1 block text-xs text-slate-400 [html.light_&]:text-slate-500">Địa chỉ đầy đủ</span>
                    <p className="text-sm font-medium leading-relaxed text-white [html.light_&]:text-[#0D1B2A]">
                      {fullAddress || 'Chưa cập nhật'}
                    </p>
                  </div>

                  {isValidCoordinate(venue.latitude) && isValidCoordinate(venue.longitude) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs [html.light_&]:border-slate-200">
                      <span className="text-slate-400 [html.light_&]:text-slate-500">
                        Tọa độ:{' '}
                        <strong className="font-mono text-xs text-slate-200 [html.light_&]:text-[#0D1B2A]">
                          {venue.latitude}, {venue.longitude}
                        </strong>
                      </span>
                      <a
                        href={googleMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#E6C17A]/30 bg-[#C99A47]/15 px-2.5 py-1 text-[11px] font-semibold text-[#E6C17A] transition-colors hover:border-[#E6C17A]/60 hover:bg-[#C99A47]/25 [html.light_&]:border-[#C99A47]/40 [html.light_&]:text-[#9A6B20]"
                      >
                        Google Maps <ExternalLink className="size-3" />
                      </a>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-slate-200 [html.light_&]:text-[#0D1B2A]">
                  Mô tả
                </h4>
                <div className="rounded-xl border border-white/10 bg-[#101a36]/75 p-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50/80">
                  {venue.description ? (
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200 [html.light_&]:text-slate-700">
                      {venue.description}
                    </p>
                  ) : (
                    <p className="text-sm italic text-slate-400 [html.light_&]:text-slate-500">
                      Chưa có mô tả chi tiết cho địa điểm này.
                    </p>
                  )}
                </div>
              </div>

              {/* Seat maps listing inside modal */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-200 [html.light_&]:text-[#0D1B2A]">
                    Sơ đồ ghế thuộc địa điểm
                  </h4>
                  <Link
                    to={`/organizer/venues/${venue.id}/seat-maps`}
                    className="text-xs font-semibold text-[#E6C17A] hover:underline [html.light_&]:text-[#9A6B20]"
                  >
                    Quản lý tất cả
                  </Link>
                </div>
                <div className="rounded-xl border border-white/10 bg-[#101a36]/75 p-3 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50/80">
                  {loadingSeatMaps ? (
                    <p className="py-3 text-center text-xs text-slate-400 [html.light_&]:text-slate-500">
                      Đang tải danh sách sơ đồ...
                    </p>
                  ) : !seatMaps.length ? (
                    <p className="py-3 text-center text-xs text-slate-400 [html.light_&]:text-slate-500">
                      Chưa có sơ đồ ghế nào cho địa điểm này.
                    </p>
                  ) : (
                    <ul className="max-h-40 space-y-2 overflow-y-auto pr-1">
                      {seatMaps.map((sm) => (
                        <li
                          key={sm.id}
                          className="flex items-center justify-between rounded-lg border border-white/10 bg-[#0b1329]/85 px-3 py-2.5 text-xs transition-colors hover:border-[#E6C17A]/40 [html.light_&]:border-slate-200 [html.light_&]:bg-white"
                        >
                          <span className="max-w-[220px] truncate font-semibold text-white [html.light_&]:text-[#0D1B2A]" title={sm.name}>
                            {sm.name}
                          </span>
                          <span className="ml-2 shrink-0 rounded-full border border-[#E6C17A]/25 bg-[#C99A47]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#E6C17A] [html.light_&]:border-[#C99A47]/35 [html.light_&]:text-[#9A6B20]">
                            {sm.total_seats || sm.seat_count || 0} ghế
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>

            {/* Right Col: Map view */}
            <div className="lg:col-span-6 flex flex-col">
              <h4 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-slate-200 [html.light_&]:text-[#0D1B2A]">
                Vị trí trên bản đồ
              </h4>
              <div className="relative flex-1 min-h-[300px] lg:min-h-[340px] overflow-hidden rounded-xl border border-white/15 shadow-inner [html.light_&]:border-slate-200">
                <div ref={mapRef} className="z-0 h-full w-full min-h-[300px] lg:min-h-[340px]" />
                {!isValidCoordinate(venue.latitude) && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#0b1329]/80 p-4 text-center backdrop-blur-xs [html.light_&]:bg-white/85">
                    <p className="text-xs text-slate-300 [html.light_&]:text-slate-600">
                      Địa điểm này chưa có tọa độ chính xác trên bản đồ.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 bg-[#0f1933] px-6 py-3.5 [html.light_&]:border-slate-200 [html.light_&]:bg-slate-50/90">
          <Link
            to={`/organizer/venues/${venue.id}/seat-maps`}
            className="org-btn-secondary text-xs"
          >
            <Layers className="size-4" />
            Xem sơ đồ ghế
          </Link>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                onClose()
                onEdit(venue)
              }}
              className="org-btn-primary text-xs"
            >
              <Pencil className="size-3.5" />
              Chỉnh sửa
            </button>
            <button
              type="button"
              onClick={onClose}
              className="org-btn-secondary text-xs"
            >
              Đóng
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function VenueCard({ venue, onDetail, onEdit, onDelete }) {
  const location = [venue.city, venue.district].filter(Boolean).join(', ')
  const maxCap = venue.max_seats || venue.total_seats || 0

  return (
    <div className="group relative overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-b from-[#142042]/95 via-[#0e172e]/98 to-[#0b1328] p-5 shadow-[0_10px_32px_rgba(0,0,0,0.45)] backdrop-blur-md transition-all duration-300 hover:-translate-y-1 hover:border-[#E6C17A]/70 hover:shadow-[0_14px_40px_rgba(201,154,71,0.22)] [html.light_&]:from-white [html.light_&]:via-white [html.light_&]:to-slate-50/90 [html.light_&]:border-[#C99A47]/30 [html.light_&]:text-[#0D1B2A] [html.light_&]:shadow-md [html.light_&]:hover:shadow-xl [html.light_&]:hover:border-[#C99A47]">
      {/* Top golden accent line */}
      <div className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-[#E6C17A]/40 to-transparent group-hover:via-[#E6C17A] transition-all duration-300" />

      {/* Subtle corner golden ambient glow on hover */}
      <div className="pointer-events-none absolute -right-16 -top-16 h-36 w-36 rounded-full bg-[#C99A47]/10 blur-2xl group-hover:bg-[#C99A47]/20 transition-all duration-500" />

      <div className="mb-4 flex items-start gap-3.5">
        <div
          onClick={() => onDetail(venue)}
          className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-[#C99A47]/20 text-[#E6C17A] border border-[#E6C17A]/40 shadow-[0_0_16px_rgba(201,154,71,0.25)] hover:bg-[#C99A47]/30 hover:border-[#E6C17A]/75 hover:shadow-[0_0_22px_rgba(201,154,71,0.45)] hover:scale-105 transition-all duration-300 group/icon"
          title="Xem chi tiết"
        >
          <MapPin className="size-5.5 text-[#E6C17A] drop-shadow-[0_0_6px_rgba(201,154,71,0.5)] group-hover/icon:scale-110 transition-transform" />
        </div>
        <div className="flex-1 min-w-0">
          <h3
            onClick={() => onDetail(venue)}
            className="text-base font-extrabold text-white truncate cursor-pointer hover:text-[#E6C17A] transition-colors [html.light_&]:text-[#0D1B2A]"
            title="Xem chi tiết"
          >
            {venue.name}
          </h3>
          <p className="mt-1 text-sm font-medium text-slate-300 truncate [html.light_&]:text-[#1B365D]">
            {location || venue.address_line || 'Chưa cập nhật địa chỉ'}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-slate-400 [html.light_&]:text-[#536b88]">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-2.5 py-1 font-semibold text-slate-200 border border-white/10 [html.light_&]:bg-[#C99A47]/10 [html.light_&]:border-[#C99A47]/20 [html.light_&]:text-[#0D1B2A]">
              <Layers className="size-3.5 text-[#E6C17A]" />
              <span><strong className="text-white [html.light_&]:text-[#0D1B2A]">{venue.seat_map_count || 0}</strong> sơ đồ</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-2.5 py-1 font-semibold text-slate-200 border border-white/10 [html.light_&]:bg-[#C99A47]/10 [html.light_&]:border-[#C99A47]/20 [html.light_&]:text-[#0D1B2A]">
              <Armchair className="size-3.5 text-[#E6C17A]" />
              <span>Sức chứa: <strong className="text-[#E6C17A]">{Number(maxCap).toLocaleString()}</strong> người</span>
            </span>
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 pt-3.5 border-t border-white/10 [html.light_&]:border-[#C99A47]/15">
        <button
          type="button"
          onClick={() => onDetail(venue)}
          className="org-btn-secondary text-xs"
        >
          <Eye className="size-3.5" />
          Chi tiết
        </button>
        <Link
          to={`/organizer/venues/${venue.id}/seat-maps`}
          className="org-btn-secondary text-xs"
        >
          Sơ đồ ghế
        </Link>
        <button type="button" onClick={() => onEdit(venue)} className="org-btn-secondary text-xs">
          <Pencil className="size-3.5" />
          Sửa
        </button>
        <button
          type="button"
          onClick={() => onDelete(venue)}
          className="ml-auto flex items-center gap-1 rounded-full border border-error/30 bg-error/10 px-3.5 py-1.5 text-xs font-bold text-error hover:bg-error/20 transition-colors"
        >
          <Trash2 className="size-3.5" />
          Xóa
        </button>
      </div>
    </div>
  )
}

export function OrganizerVenuesPage() {
  const { isEnglish } = useLanguage()
  const toast = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const [venues, setVenues] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [modalOpen, setModalOpen] = useState(false)
  const [detailModalOpen, setDetailModalOpen] = useState(false)
  const [editVenue, setEditVenue] = useState(null)
  const [detailVenue, setDetailVenue] = useState(null)
  const [venueToDelete, setVenueToDelete] = useState(null)

  const PAGE_SIZE = 8

  const loadVenues = useCallback(async () => {
    setLoading(true)
    try {
      const data = await getVenues()
      setVenues(data)
    } catch (err) {
      console.error(err)
      toast.error('Không thể tải danh sách địa điểm.')
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    loadVenues()
  }, [loadVenues])

  useEffect(() => {
    if (searchParams.get('action') === 'create') {
      setEditVenue(null)
      setModalOpen(true)
      const nextParams = new URLSearchParams(searchParams)
      nextParams.delete('action')
      setSearchParams(nextParams, { replace: true })
    }
  }, [searchParams, setSearchParams])

  const filtered = useMemo(() => {
    return venues.filter((v) => {
      const q = search.toLowerCase()
      return (
        v.name?.toLowerCase().includes(q) ||
        v.city?.toLowerCase().includes(q) ||
        v.address_line?.toLowerCase().includes(q)
      )
    })
  }, [venues, search])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const paginatedVenues = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE
    return filtered.slice(start, start + PAGE_SIZE)
  }, [filtered, page])

  useEffect(() => {
    if (page > totalPages) {
      setPage(1)
    }
  }, [totalPages, page])

  function openCreate() {
    setEditVenue(null)
    setModalOpen(true)
  }

  function openEdit(venue) {
    setEditVenue(venue)
    setModalOpen(true)
  }

  function openDetail(venue) {
    setDetailVenue(venue)
    setDetailModalOpen(true)
  }

  async function confirmDeleteVenue() {
    if (!venueToDelete) return
    const venue = venueToDelete
    setVenueToDelete(null)
    try {
      await deleteVenue(venue.id)
      toast.success('Đã xóa địa điểm.')
      loadVenues()
      try {
        localStorage.setItem('eventhub_venues_last_updated', Date.now().toString())
      } catch (e) {}
    } catch (err) {
      console.error(err)
      toast.error(getApiMessage(err, 'Không thể xóa địa điểm.'))
    }
  }

  return (
    <OrganizerPage
      title="Quản lý Địa điểm"

      action="Tạo địa điểm"
      onAction={openCreate}
    >
      <div className="mb-5">
        <div className="relative w-80 max-w-full">
          <Search className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400 [html.light_&]:text-[#1B365D]" />
          <input
            className="h-10 w-full rounded-xl border border-white/15 bg-[#0d172e] pl-10 pr-3 text-sm font-normal text-white outline-none focus:border-[#E6C17A] focus:ring-2 focus:ring-[#E6C17A]/20 placeholder:text-white/40 [html.light_&]:bg-white [html.light_&]:border-[#C99A47]/35 [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-[#536b88] transition-all"
            placeholder="Tìm theo tên, thành phố..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
          />
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#E6C17A] border-t-transparent" />
        </div>
      ) : !filtered.length ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-[#0e172e]/60 py-16 text-center text-sm text-slate-400 flex flex-col items-center justify-center gap-4 [html.light_&]:bg-white [html.light_&]:border-[#C99A47]/30 [html.light_&]:text-[#536b88]">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#C99A47]/15 border border-[#E6C17A]/30 text-[#E6C17A] shadow-[0_0_15px_rgba(201,154,71,0.2)]">
            <Building2 className="size-6 text-[#E6C17A]" />
          </div>
          <p>Chưa có địa điểm nào. Nhấn &quot;Tạo địa điểm&quot; để bắt đầu.</p>
          <button type="button" onClick={openCreate} className="org-btn-primary">
            <Building2 className="size-4" />
            Tạo địa điểm
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {paginatedVenues.map((venue) => (
              <VenueCard
                key={venue.id}
                venue={venue}
                onDetail={openDetail}
                onEdit={openEdit}
                onDelete={(v) => setVenueToDelete(v)}
              />
            ))}
          </div>

          {totalPages > 1 && (
            <div className="mt-4 flex flex-col sm:flex-row items-center justify-between gap-3 px-2 py-3 border-t border-white/5">
              <span className="text-xs text-subtle font-medium">
                {isEnglish
                  ? `Showing ${(page - 1) * PAGE_SIZE + 1} - ${Math.min(page * PAGE_SIZE, filtered.length)} of ${filtered.length} venues`
                  : `Hiển thị ${(page - 1) * PAGE_SIZE + 1} - ${Math.min(page * PAGE_SIZE, filtered.length)} trong tổng số ${filtered.length} địa điểm`}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="grid size-8 place-items-center rounded-xl border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  title={isEnglish ? 'Previous page' : 'Trang trước'}
                >
                  <ChevronLeft className="size-4" />
                </button>
                {getPaginationItems(page, totalPages).map((item) => {
                  if (typeof item === 'string') {
                    return (
                      <span
                        key={item}
                        className="grid size-8 place-items-center text-xs font-bold text-slate-500 select-none"
                        aria-hidden="true"
                      >
                        ...
                      </span>
                    )
                  }
                  const pNum = item
                  return (
                    <button
                      key={pNum}
                      type="button"
                      onClick={() => setPage(pNum)}
                      className={`size-8 rounded-xl text-xs font-bold transition cursor-pointer ${page === pNum
                          ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] font-black shadow-md shadow-[#C99A47]/30'
                          : 'border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary'
                        }`}
                    >
                      {pNum}
                    </button>
                  )
                })}
                <button
                  type="button"
                  className="grid size-8 place-items-center rounded-xl border border-border-soft/40 text-subtle bg-panel-soft hover:border-tertiary hover:text-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  title={isEnglish ? 'Next page' : 'Trang kế tiếp'}
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <VenueDetailModal
        open={detailModalOpen}
        venue={detailVenue}
        onClose={() => setDetailModalOpen(false)}
        onEdit={openEdit}
      />

      <VenueFormModal
        open={modalOpen}
        editVenue={editVenue}
        onClose={() => setModalOpen(false)}
        onSaved={() => {
          const message = editVenue?.id ? 'Đã cập nhật địa điểm.' : 'Đã tạo địa điểm mới.'
          toast.success(message)
          loadVenues()
          try {
            localStorage.setItem('eventhub_venues_last_updated', Date.now().toString())
          } catch (e) {}
        }}
      />

      <ConfirmModal
        open={Boolean(venueToDelete)}
        title="Xóa địa điểm"
        message={`Bạn có chắc chắn muốn xóa địa điểm "${venueToDelete?.name}"? Hành động này không thể hoàn tác.`}
        confirmText="Xóa địa điểm"
        cancelText="Hủy"
        tone="danger"
        onConfirm={confirmDeleteVenue}
        onCancel={() => setVenueToDelete(null)}
      />
    </OrganizerPage>
  )
}

