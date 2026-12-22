import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Banknote,
  Check,
  CheckCircle2,
  Coins,
  Copy,
  CreditCard,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WalletCards,
  Wifi,
} from 'lucide-react'
import payosLoginScreenshot from '@/assets/payos-login.webp'
import payosVerifyScreenshot from '@/assets/payos-verify.webp'
import payosBankScreenshot from '@/assets/payos-bank.webp'
import payosChannelListScreenshot from '@/assets/payos-channel-list.webp'
import payosCreateChannelScreenshot from '@/assets/payos-create-channel.webp'
import payosKeysScreenshot from '@/assets/payos-keys.webp'
import payosPayoutStep1Screenshot from '@/assets/payos-payout-step1.png'
import payosPayoutStep3Screenshot from '@/assets/payos-payout-step3.png'
import payosPayoutStep4Screenshot from '@/assets/payos-payout-step4.png'
import { http as api } from '@/services/http.js'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { renderCosmicTitle } from '@/lib/formatTitle.jsx'
import { VIETNAMESE_BANKS } from '@/constants/banks.js'
import { OrganizerPage, OrganizerPanel } from './OrganizerComponents.jsx'
const STEP_TITLES = [
  'Chọn PayOS',
  'Thông tin ngân hàng',
  'Kết nối PayOS',
]

const BANK_OPTIONS = VIETNAMESE_BANKS
  .filter((b) => !['VTLMONEY', 'VNPTMONEY'].includes(b.code))
  .map((b) => b.shortName)

const PAYOS_GUIDE_STEPS = [
  {
    title: 'Đăng nhập payOS',
    detail: 'Bấm nút Mở PayOS, đăng nhập bằng email và mật khẩu tài khoản payOS của bạn.',
    image: payosLoginScreenshot,
  },
  {
    title: 'Xác thực tổ chức',
    detail: 'Trong menu bên trái, chọn Xác thực tổ chức và hoàn tất thông tin theo loại tài khoản phù hợp.',
    image: payosVerifyScreenshot,
  },
  {
    title: 'Liên kết tài khoản ngân hàng',
    detail: 'Vào mục Ngân hàng, bấm Thêm tài khoản và liên kết tài khoản nhận tiền bán vé.',
    image: payosBankScreenshot,
  },
  {
    title: 'Tạo kênh thanh toán',
    detail: 'Vào Kênh thanh toán, bấm Tạo kênh thanh toán.',
    image: payosChannelListScreenshot,
  },
  {
    title: 'Nhập thông tin kênh',
    detail: 'Chọn Website, nhập tên kênh ví dụ EventHub, thêm logo nếu có, chọn ngân hàng chính nhận tiền rồi bấm Tạo kênh thanh toán và tích hợp.',
    image: payosCreateChannelScreenshot,
  },
  {
    title: 'Lấy 3 key',
    detail: 'Sau khi tạo kênh thành công, copy Client ID, API Key và Checksum Key rồi dán vào form bên phải đúng thứ tự.',
    image: payosKeysScreenshot,
  },
]

const PAYOS_PAYOUT_GUIDE_STEPS = [
  {
    stepNumber: 1,
    title: 'Kích hoạt dịch vụ Kênh chi (Payouts)',
    detail: 'Đăng nhập my.payos.vn bằng tài khoản của Ban tổ chức. Vào menu Thiết lập > chọn Hồ sơ, tìm mục Thay đổi dịch vụ, tick chọn Kênh chi (Payouts) và bấm Hoàn tất.',
    note: 'Tài khoản payOS cần hoàn tất xác thực danh tính tổ chức/doanh nghiệp để được duyệt dịch vụ Chi hộ.',
    badge: 'Bước quan trọng nhất',
    image: payosPayoutStep1Screenshot,
  },
  {
    stepNumber: 2,
    title: 'Liên kết & nạp số dư Ví Bảo Kim',
    detail: 'payOS sử dụng ví điện tử Bảo Kim (Baokim) làm quỹ đảm bảo cho lệnh chi tiền. Hoàn tất liên kết ví Bảo Kim (thông tin định danh trùng khớp với payOS) và nạp tiền ký quỹ để làm nguồn chi hoàn vé.',
    actionLabel: 'Tìm hiểu Ví Bảo Kim',
    actionUrl: 'https://baokim.vn',
    note: 'Số tiền hoàn trả sẽ được trừ trực tiếp từ số dư khả dụng của ví Bảo Kim này.',
    badge: 'Nguồn tiền chi trả',
  },
  {
    stepNumber: 3,
    title: 'Cấu hình Kênh chi & Thêm IP Whitelist',
    detail: 'Trong mục Kênh chi trên PayOS, thiết lập hạn mức chi. Sau đó nhập địa chỉ IP của máy chủ EventHub vào danh sách IP Whitelist theo chuẩn an toàn bắt buộc của PayOS.',
    note: 'payOS sẽ từ chối lệnh chi tiền nếu địa chỉ IP của server gọi API không nằm trong danh sách IP Whitelist.',
    badge: 'Bảo mật IP Server',
    image: payosPayoutStep3Screenshot,
  },
  {
    stepNumber: 4,
    title: 'Lấy bộ 3 Key Kênh chi & Dán vào form',
    detail: 'Sau khi kênh chi kích hoạt thành công, copy Client ID, API Key và Checksum Key của Kênh chi và dán vào form bên cạnh, sau đó nhấn "Kiểm tra kết nối Kênh chi".',
    note: 'Bộ 3 khóa này được cấp riêng cho Kênh chi trên PayOS để đảm bảo tính an toàn và phân quyền độc lập.',
    badge: 'Kết nối API',
    image: payosPayoutStep4Screenshot,
  },
]

function maskValue(value, visiblePrefix = 5) {
  if (!value) return '••••••••••'
  if (value.length <= visiblePrefix) return `${value}••••`
  return `${value.slice(0, visiblePrefix)}${'•'.repeat(6)}`
}

export function OrganizerPaymentSettingsPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [testing, setTesting] = useState(false)
  const [channel, setChannel] = useState(null)
  const [step, setStep] = useState(1)
  const [isEditing, setIsEditing] = useState(false)
  const [isEditingPayout, setIsEditingPayout] = useState(false)
  const [testState, setTestState] = useState({ status: 'idle', message: '' })
  const [guideImageIndex, setGuideImageIndex] = useState(0)

  // Active tab: 'inbound' | 'payout'
  const [activeTab, setActiveTab] = useState(() => location.state?.tab || 'inbound')

  // Payout Channel State
  const [payoutFormData, setPayoutFormData] = useState({
    client_id: '',
    api_key: '',
    checksum_key: '',
  })
  const [payoutTesting, setPayoutTesting] = useState(false)
  const [payoutTestState, setPayoutTestState] = useState({ status: 'idle', message: '', balance: null })
  const [payoutGuideIndex, setPayoutGuideIndex] = useState(0)
  const [serverIp, setServerIp] = useState('')
  const [egressGateway, setEgressGateway] = useState(null)

  const [bankInfo, setBankInfo] = useState({
    bank: '',
    accountNumber: '',
    accountHolder: '',
  })

  const [formData, setFormData] = useState({
    client_id: '',
    api_key: '',
    checksum_key: '',
  })
  const [error, setError] = useState(location.state?.error || null)
  const [otpModal, setOtpModal] = useState({
    open: false,
    scope: 'PAYMENT_SETTINGS_WRITE',
    challengeId: '',
    maskedEmail: '',
    otp: '',
    loading: false,
    verifying: false,
    error: '',
    pendingAction: null,
  })
  const returnTo = location.state?.returnTo

  useEffect(() => {
    let cancelled = false
    let refreshTimer = null

    const loadInitial = async () => {
      const incoming = await fetchChannel({ silent: false })
      if (!cancelled && incoming?.egress_status?.checking) {
        refreshTimer = setTimeout(() => {
          if (!cancelled) {
            fetchChannel({ silent: true })
          }
        }, 2500)
      }
    }

    loadInitial()
    return () => {
      cancelled = true
      if (refreshTimer) clearTimeout(refreshTimer)
    }
  }, [])

  const fetchChannel = async ({ silent = false } = {}) => {
    try {
      if (!silent) {
        setLoading(true)
        setLoadError('')
      }
      const res = await api.get('/organizer/payments/channel')
      const incoming = res.data?.data
      if (incoming) {
        setChannel(incoming)
        if (!silent) {
          setFormData({ client_id: incoming.client_id || '', api_key: '', checksum_key: '' })
          setBankInfo({
            bank: incoming.bank_name || '',
            accountNumber: incoming.bank_account_masked || '',
            accountHolder: incoming.bank_account_holder || '',
          })
          if (incoming.payout_client_id) {
            setPayoutFormData({
              client_id: incoming.payout_client_id || '',
              api_key: '',
              checksum_key: '',
            })
          }
          if (incoming.status === 'ACTIVE' || incoming.status === 'FROZEN') {
            setIsEditing(false)
          }
          if ((incoming.payout_status === 'ACTIVE' || incoming.payout_status === 'FROZEN') && incoming.payout_client_id) {
            setIsEditingPayout(false)
          }
        }

        if (incoming.server_ip) {
          setServerIp(incoming.server_ip)
        }
        if (incoming.egress) {
          setEgressGateway(incoming.egress)
        }
      }
      return incoming
    } catch (err) {
      if (!silent) {
        console.error(err)
        setLoadError(getApiMessage(err, 'Không thể tải thông tin cài đặt thanh toán. Vui lòng thử lại.'))
      }
      return null
    } finally {
      if (!silent) setLoading(false)
    }
  }

  const validateStep2 = () => {
    if (!bankInfo.bank) return 'Vui lòng chọn ngân hàng.'
    const rawAcc = bankInfo.accountNumber ? bankInfo.accountNumber.trim() : ''
    const cleanAcc = rawAcc.replace(/[\s.\-_]/g, '')
    if (!cleanAcc && !channel?.bank_account_masked) return 'Vui lòng nhập số tài khoản.'
    const isMasked = cleanAcc.includes('*') || cleanAcc.includes('•')
    if (cleanAcc && !isMasked && !/^[0-9A-Za-z]{4,30}$/.test(cleanAcc)) {
      return 'Số tài khoản ngân hàng không hợp lệ (4-30 ký tự chữ hoặc số).'
    }
    if (!bankInfo.accountHolder.trim()) return 'Vui lòng nhập tên chủ tài khoản.'
    return ''
  }

  const hasStoredCredentials = Boolean(channel?.client_id)
  const hasNewCredentialInput =
    formData.api_key.trim() ||
    formData.checksum_key.trim() ||
    formData.client_id.trim() !== (channel?.client_id || '')

  const safeChannelMeta = useMemo(
    () => ({
      merchantId: channel?.client_id ? maskValue(channel.client_id, 6) : 'PAYOS_••••••',
      connectionKey: '••••••••••••',
      verificationKey: '••••••••••••',
    }),
    [channel],
  )

  const isPayoutActive = channel?.payout_status === 'ACTIVE' && Boolean(channel?.payout_client_id)
  const hasStoredPayoutCredentials = Boolean(channel?.payout_client_id)

  const safePayoutMeta = useMemo(
    () => ({
      merchantId: channel?.payout_client_id
        ? maskValue(channel.payout_client_id, 6)
        : 'PAYOS_••••••',
      connectionKey: '••••••••••••',
      verificationKey: '••••••••••••',
    }),
    [channel],
  )

  const requestOtpAndRun = async (scope, actionFn) => {
    setOtpModal({
      open: true,
      scope,
      challengeId: '',
      maskedEmail: '',
      otp: '',
      loading: true,
      verifying: false,
      error: '',
      pendingAction: actionFn,
    })
    try {
      const res = await api.post('/organizer/payments/sensitive-otp/start', { scope })
      const data = res.data?.data || {}
      setOtpModal((prev) => ({
        ...prev,
        challengeId: data.challengeId || '',
        maskedEmail: data.email || '',
        loading: false,
      }))
    } catch (err) {
      const msg = getApiMessage(err, 'Không thể gửi mã OTP xác thực.')
      setOtpModal((prev) => ({ ...prev, loading: false, error: msg }))
    }
  }

  const handleConfirmOtpModal = async (e) => {
    e?.preventDefault()
    if (!otpModal.challengeId || !/^\d{6}$/.test(otpModal.otp.trim())) {
      setOtpModal((prev) => ({ ...prev, error: 'Vui lòng nhập đầy đủ mã OTP 6 chữ số.' }))
      return
    }
    setOtpModal((prev) => ({ ...prev, verifying: true, error: '' }))
    try {
      const verifyRes = await api.post('/organizer/payments/sensitive-otp/verify', {
        challengeId: otpModal.challengeId,
        otp: otpModal.otp.trim(),
        scope: otpModal.scope,
      })
      const token = verifyRes.data?.data?.sensitiveToken
      const actionFn = otpModal.pendingAction
      setOtpModal((prev) => ({ ...prev, open: false, verifying: false, pendingAction: null, otp: '' }))
      if (typeof actionFn === 'function') {
        await actionFn(token)
      }
    } catch (err) {
      const msg = getApiMessage(err, 'Mã OTP không chính xác hoặc đã hết hạn.')
      setOtpModal((prev) => ({ ...prev, verifying: false, error: msg }))
    }
  }

  const executeConnectionTestWithToken = async (sensitiveToken) => {
    setError(null)
    setTesting(true)
    setTestState({ status: 'loading', message: '' })
    try {
      const rawAcc = bankInfo.accountNumber ? bankInfo.accountNumber.trim() : ''
      const cleanAcc = rawAcc.replace(/[\s.\-_]/g, '')

      const payload = {
        client_id: formData.client_id.trim(),
        bank_name: bankInfo.bank.trim(),
        bank_account_number: cleanAcc,
        bank_account_holder: bankInfo.accountHolder.trim(),
      }

      if (formData.api_key.trim() && formData.checksum_key.trim()) {
        payload.api_key = formData.api_key.trim()
        payload.checksum_key = formData.checksum_key.trim()
      }

      const res = await api.post('/organizer/payments/channel/test', payload, {
        headers: { 'X-Organizer-Sensitive-Token': sensitiveToken },
      })
      setChannel((prev) => ({ ...(prev || {}), ...(res.data?.data || {}) }))
      setFormData((prev) => ({ ...prev, api_key: '', checksum_key: '' }))
      setIsEditing(false)
      setTestState({ status: 'success', message: 'Kênh thanh toán đã được kết nối thành công.' })
      toast.success('Kênh thanh toán đã được kết nối thành công.')
      if (returnTo) {
        navigate(returnTo, {
          replace: true,
          state: { message: 'Đã kết nối PayOS. Bạn có thể gửi duyệt sự kiện để hệ thống kiểm tra gói dịch vụ.' },
        })
      } else {
        fetchChannel({ silent: true })
      }
    } catch (err) {
      const message = getApiMessage(err, 'Không thể kết nối. Vui lòng kiểm tra lại Client ID, API Key và Checksum Key.')
      setTestState({ status: 'error', message })
      toast.error(message)
    } finally {
      setTesting(false)
    }
  }

  const runConnectionTest = async () => {
    setError(null)
    try {
      const rawAcc = bankInfo.accountNumber ? bankInfo.accountNumber.trim() : ''
      const cleanAcc = rawAcc.replace(/[\s.\-_]/g, '')

      const missingBank = []
      if (!bankInfo.bank.trim()) missingBank.push('Ngân hàng')
      if (!cleanAcc && !channel?.bank_account_masked) missingBank.push('Số tài khoản')
      if (!bankInfo.accountHolder.trim()) missingBank.push('Tên chủ tài khoản')
      if (missingBank.length > 0) {
        throw new Error(`Thiếu thông tin ở Bước 2: ${missingBank.join(', ')}. Vui lòng quay lại Bước 2 để bổ sung.`)
      }

      const clientId = formData.client_id.trim()
      const apiKey = formData.api_key.trim()
      const checksumKey = formData.checksum_key.trim()

      if (!clientId) {
        throw new Error('Vui lòng nhập Client ID.')
      }

      if (!hasStoredCredentials) {
        const missingKeys = []
        if (!apiKey) missingKeys.push('API Key')
        if (!checksumKey) missingKeys.push('Checksum Key')
        if (missingKeys.length > 0) {
          throw new Error(`Vui lòng nhập đầy đủ ${missingKeys.join(' và ')} trước khi kiểm tra kết nối.`)
        }
      } else if (hasNewCredentialInput) {
        if (!apiKey && !checksumKey) {
          throw new Error('Khi thay đổi Client ID, vui lòng nhập lại đầy đủ API Key và Checksum Key.')
        }
        if (!apiKey) {
          throw new Error('Vui lòng nhập thêm API Key (API Key và Checksum Key phải được nhập cùng nhau).')
        }
        if (!checksumKey) {
          throw new Error('Vui lòng nhập thêm Checksum Key (API Key và Checksum Key phải được nhập cùng nhau).')
        }
      }

      const secretPattern = /^[\w-]{16,200}$/
      if (apiKey && !secretPattern.test(apiKey)) {
        throw new Error('API Key không hợp lệ (cần từ 16 đến 200 ký tự chữ, số, dấu "-" hoặc "_").')
      }
      if (checksumKey && !secretPattern.test(checksumKey)) {
        throw new Error('Checksum Key không hợp lệ (cần từ 16 đến 200 ký tự chữ, số, dấu "-" hoặc "_").')
      }

      await requestOtpAndRun('PAYMENT_SETTINGS_WRITE', executeConnectionTestWithToken)
    } catch (err) {
      const message = getApiMessage(err, 'Không thể kết nối. Vui lòng kiểm tra lại Client ID, API Key và Checksum Key.')
      setTestState({ status: 'error', message })
      toast.error(message)
    }
  }

  const handleEditSettings = (targetStep = 1) => {
    setError(null)
    setTestState({ status: 'idle', message: '' })
    setFormData({ client_id: channel?.client_id || '', api_key: '', checksum_key: '' })
    setStep(targetStep)
    setIsEditing(true)
  }

  const handleEmergencyFreeze = async () => {
    await requestOtpAndRun('PAYMENT_CHANNEL_FREEZE', async (sensitiveToken) => {
      try {
        await api.post(
          '/organizer/payments/channel/freeze',
          { reason: 'EMERGENCY_FREEZE_BY_ORGANIZER' },
          { headers: { 'X-Organizer-Sensitive-Token': sensitiveToken } },
        )
        toast.success('Đã tạm khóa khẩn cấp kênh thanh toán. Các đơn mới đã bị chặn, webhook & đối soát đơn cũ vẫn hoạt động.')
        await fetchChannel()
      } catch (err) {
        toast.error(getApiMessage(err, 'Không thể tạm khóa kênh thanh toán.'))
      }
    })
  }

  const handleUnfreezeChannel = async () => {
    await requestOtpAndRun('PAYMENT_CHANNEL_FREEZE', async (sensitiveToken) => {
      try {
        await api.post(
          '/organizer/payments/channel/unfreeze',
          {},
          { headers: { 'X-Organizer-Sensitive-Token': sensitiveToken } },
        )
        toast.success('Đã mở khóa kênh thanh toán thành công.')
        await fetchChannel()
      } catch (err) {
        toast.error(getApiMessage(err, 'Không thể mở khóa kênh thanh toán. Vui lòng xoay vòng API Key & Checksum Key mới nếu khóa cũ đã thu hồi.'))
      }
    })
  }

  const handleDisableChannel = async () => {
    await requestOtpAndRun('PAYMENT_CHANNEL_DISABLE', async (sensitiveToken) => {
      try {
        await api.post(
          '/organizer/payments/channel/disable',
          {},
          { headers: { 'X-Organizer-Sensitive-Token': sensitiveToken } },
        )
        toast.success('Đã vô hiệu hóa kênh thanh toán.')
        await fetchChannel()
      } catch (err) {
        toast.error(getApiMessage(err, 'Không thể vô hiệu hóa kênh thanh toán.'))
      }
    })
  }

  const executePayoutTestWithToken = async (sensitiveToken) => {
    setPayoutTesting(true)
    setPayoutTestState({ status: 'loading', message: '', balance: null })
    try {
      const payoutPayload = {
        use_inbound_for_payout: false,
        payout_client_id: payoutFormData.client_id.trim(),
      }
      if (payoutFormData.api_key.trim() && payoutFormData.checksum_key.trim()) {
        payoutPayload.payout_api_key = payoutFormData.api_key.trim()
        payoutPayload.payout_checksum_key = payoutFormData.checksum_key.trim()
      }

      // Atomic verify-then-save on backend (never clobbers existing ACTIVE payout config on failure!)
      const res = await api.post('/organizer/payments/channel/payout/test', payoutPayload, {
        headers: { 'X-Organizer-Sensitive-Token': sensitiveToken },
      })
      const data = res.data?.data
      setPayoutFormData((prev) => ({ ...prev, api_key: '', checksum_key: '' }))
      setIsEditingPayout(false)
      setPayoutTestState({
        status: 'success',
        message: res.data?.message || 'Kết nối Kênh chi PayOS thành công. Kênh chi đã kích hoạt.',
        balance: data?.balance,
      })
      toast.success('Kết nối Kênh chi PayOS thành công!')
      await fetchChannel()
    } catch (err) {
      const msg = getApiMessage(err, 'Không thể kết nối Kênh chi PayOS. Vui lòng kiểm tra lại cấu hình.')
      setPayoutTestState({ status: 'error', message: msg, balance: null })
      toast.error(msg)
    } finally {
      setPayoutTesting(false)
    }
  }

  // Payout Actions
  const runPayoutConnectionTest = async () => {
    setPayoutTestState({ status: 'idle', message: '', balance: null })
    try {
      const hasStored = Boolean(channel?.payout_client_id)
      const hasNewInput =
        payoutFormData.api_key.trim() ||
        payoutFormData.checksum_key.trim() ||
        payoutFormData.client_id.trim() !== (channel?.payout_client_id || '')

      if (!hasStored || hasNewInput) {
        if (!payoutFormData.client_id.trim() || !payoutFormData.api_key.trim() || !payoutFormData.checksum_key.trim()) {
          throw new Error('Vui lòng nhập đầy đủ Client ID, API Key và Checksum Key cho Kênh chi.')
        }
      }

      await requestOtpAndRun('PAYOUT_SETTINGS_WRITE', executePayoutTestWithToken)
    } catch (err) {
      const msg = getApiMessage(err, 'Không thể kết nối Kênh chi PayOS. Vui lòng kiểm tra lại cấu hình.')
      setPayoutTestState({ status: 'error', message: msg, balance: null })
      toast.error(msg)
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <Loader2 className="size-8 animate-spin text-[#E6C17A]" />
      </div>
    )
  }

  if (loadError && !channel) {
    return (
      <OrganizerPage title="Cài đặt Thanh toán & Chi hộ">
        <div className="rounded-2xl border border-rose-400/35 bg-surface/80 p-6 shadow-[0_4px_24px_rgba(0,0,0,0.18)] backdrop-blur-sm space-y-4 [html.light_&]:bg-white [html.light_&]:border-rose-200 [html.light_&]:shadow-lg">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 size-5 shrink-0 text-rose-400 [html.light_&]:text-rose-600" />
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-content [html.light_&]:text-[#0D1B2A]">
                Không thể tải thông tin cài đặt thanh toán
              </h2>
              <p className="text-sm text-subtle [html.light_&]:text-slate-600">
                {loadError}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => fetchChannel({ silent: false })}
              className="org-btn-primary cursor-pointer"
            >
              <RefreshCw className="size-4" />
              Thử lại
            </button>
            <button
              type="button"
              onClick={() => navigate(returnTo || '/organizer/events')}
              className="org-btn-secondary cursor-pointer"
            >
              {returnTo ? 'Quay lại sự kiện' : 'Đi tới Quản lý sự kiện'}
            </button>
          </div>
        </div>
      </OrganizerPage>
    )
  }

  const isActive = channel?.status === 'ACTIVE'
  const isFrozen = channel?.status === 'FROZEN'
  const showSavedSettings = (isActive || isFrozen) && !isEditing
  const isPayoutFrozen = channel?.payout_status === 'FROZEN' && Boolean(channel?.payout_client_id)
  const showSavedPayoutSettings = (isPayoutActive || isPayoutFrozen) && !isEditingPayout
  const restrictions = channel?.restrictions || null
  const isInboundIdentityLocked = Boolean(channel?.client_id && restrictions?.inbound_identity_locked)
  const isFirstPayoutSetup = !channel?.payout_client_id && channel?.payout_status !== 'ACTIVE' && channel?.payout_status !== 'SAME_AS_INBOUND'
  const isPayoutIdentityLocked = Boolean(!isFirstPayoutSetup && restrictions?.payout_identity_locked)

  return (
    <OrganizerPage
      title="Cài đặt Thanh toán & Chi hộ"
    >
      {/* Channel Switcher Buttons - Below Title, Same Row, Right-aligned */}
      <div className="mb-5 flex flex-wrap sm:flex-nowrap items-center justify-start sm:justify-end gap-2 sm:gap-3">
        <button
          type="button"
          onClick={() => setActiveTab('inbound')}
          className={`inline-flex shrink-0 items-center gap-1.5 sm:gap-2 rounded-full border px-3.5 sm:px-5 py-2 sm:py-2.5 text-xs sm:text-sm font-extrabold transition-all duration-200 active:scale-95 cursor-pointer whitespace-nowrap ${activeTab === 'inbound'
            ? 'border-[#E6C17A] bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 ring-1 ring-[#E6C17A]/60'
            : 'border-[#C99A47]/45 bg-[#C99A47]/10 text-[#E6C17A] hover:border-[#E6C17A] hover:bg-[#C99A47]/20 hover:text-white [html.light_&]:bg-[#FAF4EB] [html.light_&]:text-[#1B365D] [html.light_&]:hover:bg-[#C99A47]/25'
            }`}
        >
          <ArrowDownLeft className={`size-3.5 sm:size-4 shrink-0 ${activeTab === 'inbound' ? 'text-[#0D1B2A]' : 'text-[#E6C17A]'}`} />
          <span><span className="sm:hidden">Kênh thu (Bán vé)</span><span className="hidden sm:inline">Kênh thu (Nhận tiền bán vé)</span></span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('payout')}
          className={`inline-flex shrink-0 items-center gap-1.5 sm:gap-2 rounded-full border px-3.5 sm:px-5 py-2 sm:py-2.5 text-xs sm:text-sm font-extrabold transition-all duration-200 active:scale-95 cursor-pointer whitespace-nowrap ${activeTab === 'payout'
            ? 'border-[#E6C17A] bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-[#0D1B2A] shadow-md shadow-[#C99A47]/30 ring-1 ring-[#E6C17A]/60'
            : 'border-[#C99A47]/45 bg-[#C99A47]/10 text-[#E6C17A] hover:border-[#E6C17A] hover:bg-[#C99A47]/20 hover:text-white [html.light_&]:bg-[#FAF4EB] [html.light_&]:text-[#1B365D] [html.light_&]:hover:bg-[#C99A47]/25'
            }`}
        >
          <ArrowUpRight className={`size-3.5 sm:size-4 shrink-0 ${activeTab === 'payout' ? 'text-[#0D1B2A]' : 'text-[#E6C17A]'}`} />
          <span>Kênh chi (Hoàn tiền)</span>
        </button>
      </div>

      <div>

        {/* ========================================================================= */}
        {/* TAB 1: KÊNH THU (INBOUND PAYMENT CHANNEL)                                  */}
        {/* ========================================================================= */}
        {activeTab === 'inbound' && (
          <div className="space-y-6">
            <div className="rounded-2xl border border-border-soft/30 bg-surface/80 p-6 shadow-[0_4px_24px_rgba(0,0,0,0.18)] backdrop-blur-sm [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:shadow-lg">
            {!showSavedSettings && (
              <>
                {(isActive || isFrozen) && isEditing && (
                  <div className="mb-4 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setError(null)
                        setTestState({ status: 'idle', message: '' })
                        setIsEditing(false)
                      }}
                      className="org-btn-secondary cursor-pointer"
                    >
                      Quay lại thông tin đã lưu
                    </button>
                  </div>
                )}
                <StepNav
                  step={step}
                  onSelectStep={(targetStep) => {
                    if (!testing && targetStep < step) setStep(targetStep)
                  }}
                />

                {step === 1 && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-2xl font-bold text-content [html.light_&]:text-[#0D1B2A]">Chọn PayOS</h2>
                  <p className="mt-2 text-sm text-subtle [html.light_&]:text-slate-600 lg:whitespace-nowrap">
                    EventHub dùng PayOS để tạo mã QR, ghi nhận thanh toán tự động và xuất vé sau khi khách hàng thanh toán.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="w-full rounded-2xl border border-tertiary/30 bg-tertiary/10 p-6 text-left transition hover:border-tertiary/60 hover:bg-tertiary/10 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:hover:border-[#C99A47]/60 [html.light_&]:shadow-sm cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex gap-3">
                      <div className="grid size-11 place-items-center rounded-xl border border-tertiary/35 bg-tertiary/15 text-primary [html.light_&]:bg-amber-500/10 [html.light_&]:border-[#C99A47]/30 [html.light_&]:text-[#B45309]">
                        <Wifi className="size-5" />
                      </div>
                      <div>
                        <h3 className="font-semibold text-content [html.light_&]:text-[#0D1B2A]">PayOS</h3>
                        <p className="text-sm text-subtle [html.light_&]:text-slate-600">Khuyến dùng cho bán vé sự kiện tại Việt Nam</p>
                      </div>
                    </div>
                    {isActive && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/15 px-3 py-1 text-xs font-semibold text-success [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-200 [html.light_&]:text-emerald-700">
                        <CheckCircle2 className="size-3.5" />
                        Đang hoạt động
                      </span>
                    )}
                  </div>

                  <ul className="mt-5 grid gap-2 text-sm text-content [html.light_&]:text-slate-700 sm:grid-cols-2">
                    <li className="flex items-center gap-2"><CheckCircle2 className="size-4 text-success" /> Thanh toán qua mã QR</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="size-4 text-success" /> Chuyển khoản ngân hàng</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="size-4 text-success" /> Ghi nhận thanh toán tự động</li>
                    <li className="flex items-center gap-2"><CheckCircle2 className="size-4 text-success" /> Xuất vé sau khi thanh toán</li>
                  </ul>
                </button>

                <WizardFooter onNext={() => setStep(2)} nextLabel="Tiếp tục" />
              </div>
            )}

            {step === 2 && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-2xl font-bold text-content [html.light_&]:text-[#0D1B2A]">Thông tin ngân hàng</h2>
                  <p className="mt-2 text-sm text-subtle [html.light_&]:text-slate-600">
                    Nhập tài khoản ngân hàng chính sẽ nhận doanh thu bán vé từ kênh thanh toán PayOS.
                  </p>
                </div>

                {isInboundIdentityLocked && (
                  <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 text-xs space-y-1.5 text-amber-200 [html.light_&]:bg-amber-50 [html.light_&]:border-amber-300 [html.light_&]:text-amber-900">
                    <p className="font-bold flex items-center gap-1.5 text-sm">
                      <AlertCircle className="size-4 shrink-0" />
                      Thông tin ngân hàng & Client ID đang được khóa (Kiểm soát chặt vừa)
                    </p>
                    {restrictions?.reasons?.map((reason, idx) => (
                      <p key={idx}>• {reason}</p>
                    ))}
                    {restrictions?.guidance && <p className="pt-1 font-medium">{restrictions.guidance}</p>}
                  </div>
                )}

                <div className="grid gap-5 md:grid-cols-2">
                  <div className="md:col-span-2">
                    <label htmlFor="bank" className="mb-1.5 block text-sm font-semibold text-content [html.light_&]:text-[#0D1B2A]">Ngân hàng</label>
                    <select
                      id="bank"
                      disabled={isInboundIdentityLocked}
                      value={bankInfo.bank}
                      onChange={(e) => setBankInfo((prev) => ({ ...prev, bank: e.target.value }))}
                      className="w-full rounded-xl border border-border-soft/40 bg-panel-soft px-4 py-2.5 text-sm text-content outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60 [html.light_&]:bg-white [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] [html.light_&]:focus:border-[#C99A47] [html.light_&]:focus:ring-[#C99A47]/20"
                    >
                      <option value="" className="bg-surface text-content [html.light_&]:bg-white [html.light_&]:text-slate-800">Chọn ngân hàng</option>
                      {BANK_OPTIONS.map((bank) => (
                        <option key={bank} value={bank} className="bg-surface text-content [html.light_&]:bg-white [html.light_&]:text-slate-800">{bank}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="account-number" className="mb-1.5 block text-sm font-semibold text-content [html.light_&]:text-[#0D1B2A]">Số tài khoản</label>
                    <input
                      id="account-number"
                      disabled={isInboundIdentityLocked}
                      value={bankInfo.accountNumber}
                      onChange={(e) => setBankInfo((prev) => ({ ...prev, accountNumber: e.target.value }))}
                      className="w-full rounded-xl border border-border-soft/40 bg-panel-soft px-4 py-2.5 text-sm text-content outline-none placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60 [html.light_&]:bg-white [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-slate-400 [html.light_&]:focus:border-[#C99A47] [html.light_&]:focus:ring-[#C99A47]/20"
                      placeholder="Nhập số tài khoản"
                    />
                  </div>
                  <div>
                    <label htmlFor="account-holder" className="mb-1.5 block text-sm font-semibold text-content [html.light_&]:text-[#0D1B2A]">Tên chủ tài khoản</label>
                    <input
                      id="account-holder"
                      disabled={isInboundIdentityLocked}
                      value={bankInfo.accountHolder}
                      onChange={(e) => setBankInfo((prev) => ({ ...prev, accountHolder: e.target.value.toUpperCase() }))}
                      className="w-full rounded-xl border border-border-soft/40 bg-panel-soft px-4 py-2.5 text-sm text-content outline-none placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/15 uppercase disabled:cursor-not-allowed disabled:opacity-60 [html.light_&]:bg-white [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-slate-400 [html.light_&]:focus:border-[#C99A47] [html.light_&]:focus:ring-[#C99A47]/20"
                      placeholder="Nhập tên chủ tài khoản"
                    />
                  </div>
                </div>

                <p className="text-sm italic text-subtle [html.light_&]:text-slate-600">
                  * Lưu ý: Thông tin ngân hàng tại đây dùng để đối chiếu nội bộ với hồ sơ KYC. Tài khoản ngân hàng thụ hưởng thực tế của Kênh thu/Kênh chi được quản lý trực tiếp trên cổng my.payos.vn.
                </p>

                {error && (
                  <div className="flex items-start gap-2 rounded-xl border border-red-400/40 bg-red-500/10 p-3 text-sm text-red-300 [html.light_&]:bg-red-50 [html.light_&]:text-red-700 [html.light_&]:border-red-300">
                    <AlertCircle className="mt-0.5 size-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <WizardFooter
                  onBack={() => setStep(1)}
                  onNext={() => {
                    const message = validateStep2()
                    if (message) {
                      setError(message)
                      return
                    }
                    setError(null)
                    setStep(3)
                  }}
                />
              </div>
            )}

            {step === 3 && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-2xl font-bold text-content [html.light_&]:text-[#0D1B2A]">Kết nối PayOS</h2>
                  <p className="mt-2 text-sm text-subtle [html.light_&]:text-slate-600">
                    Làm theo checklist bên trái để tạo kênh thanh toán trên payOS, sau đó copy 3 key và dán vào form bên phải.
                  </p>
                </div>

                <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(360px,0.85fr)]">
                  <section className="space-y-4 rounded-2xl border border-border-soft/30 bg-panel-soft/60 p-5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-base font-bold text-content [html.light_&]:text-[#0D1B2A]">Checklist tạo 3 key</h3>
                        <p className="text-sm text-subtle [html.light_&]:text-slate-600">Chọn từng bước để xem ảnh hướng dẫn ngay bên dưới bước đó.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => window.open('https://my.payos.vn', '_blank', 'noopener,noreferrer')}
                        className="org-btn-primary"
                      >
                        Mở PayOS
                        <ExternalLink className="size-4" />
                      </button>
                    </div>

                    <ol className="space-y-2">
                      {PAYOS_GUIDE_STEPS.map((item, index) => {
                        const isSelected = guideImageIndex === index
                        return (
                          <li key={item.title}>
                            <button
                              type="button"
                              onClick={() => setGuideImageIndex(index)}
                              className={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${isSelected
                                ? 'border-primary/60 bg-primary/10 shadow-sm [html.light_&]:border-[#C99A47] [html.light_&]:bg-amber-500/10'
                                : 'border-border-soft/25 bg-surface/50 hover:border-primary/30 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:hover:border-[#C99A47]/40'
                                }`}
                            >
                              <span className="flex gap-3">
                                <span className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${isSelected
                                  ? 'bg-primary text-slate-950 [html.light_&]:bg-gradient-to-r [html.light_&]:from-[#C99A47] [html.light_&]:to-[#E6C17A] [html.light_&]:text-[#0D1B2A]'
                                  : 'bg-border-soft/50 text-content [html.light_&]:bg-slate-200 [html.light_&]:text-slate-700'
                                }`}>
                                  {index + 1}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm font-semibold text-content [html.light_&]:text-[#0D1B2A]">{item.title}</span>
                                  <span className="mt-1 block text-sm leading-6 text-subtle [html.light_&]:text-slate-600">{item.detail}</span>
                                  {isSelected && (
                                    <span className="mt-3 block overflow-hidden rounded-lg border border-border-soft/30 bg-surface [html.light_&]:bg-white [html.light_&]:border-slate-200">
                                      <img src={item.image} alt={item.title} className="w-full object-contain" />
                                    </span>
                                  )}
                                </span>
                              </span>
                            </button>
                          </li>
                        )
                      })}
                    </ol>
                  </section>

                  <section className="space-y-4 rounded-2xl border border-border-soft/30 bg-surface p-5 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:shadow-sm">
                    <div>
                      <h3 className="text-base font-bold text-content [html.light_&]:text-[#0D1B2A]">Nhập 3 key từ payOS</h3>
                      <p className="mt-1 text-sm text-subtle [html.light_&]:text-slate-600">Dán đúng thứ tự như payOS hiển thị: Client ID, API Key, Checksum Key.</p>
                    </div>

                    <CredentialField
                      id="client-id"
                      label="Client ID"
                      type="password"
                      disabled={isInboundIdentityLocked}
                      helperText={isInboundIdentityLocked ? 'Client ID đang khóa vì có sự kiện/giao dịch hoạt động. Bạn vẫn có thể xoay vòng API Key & Checksum Key bên dưới.' : ''}
                      value={formData.client_id}
                      badge={channel?.client_id ? 'Đã lưu' : null}
                      placeholder={hasStoredCredentials ? 'Đã lưu (nhập nếu muốn đổi)' : 'Dán Client ID'}
                      onChange={(value) => {
                        setFormData((prev) => ({ ...prev, client_id: value }))
                        if (testState.status === 'error') setTestState({ status: 'idle', message: '' })
                      }}
                    />
                    <CredentialField
                      id="api-key"
                      label="API Key"
                      type="password"
                      value={formData.api_key}
                      badge={channel?.has_api_key ? 'Đã lưu' : null}
                      placeholder={channel?.has_api_key ? 'Đã lưu (nhập nếu muốn đổi)' : 'Dán API Key'}
                      onChange={(value) => {
                        setFormData((prev) => ({ ...prev, api_key: value }))
                        if (testState.status === 'error') setTestState({ status: 'idle', message: '' })
                      }}
                    />
                    <CredentialField
                      id="checksum-key"
                      label="Checksum Key"
                      type="password"
                      value={formData.checksum_key}
                      badge={channel?.has_checksum_key ? 'Đã lưu' : null}
                      placeholder={channel?.has_checksum_key ? 'Đã lưu (nhập nếu muốn đổi)' : 'Dán Checksum Key'}
                      onChange={(value) => {
                        setFormData((prev) => ({ ...prev, checksum_key: value }))
                        if (testState.status === 'error') setTestState({ status: 'idle', message: '' })
                      }}
                    />

                    {testState.status === 'error' && testState.message ? (
                      <p className="flex items-start gap-2 text-sm font-medium text-error [html.light_&]:text-rose-700">
                        <AlertCircle className="mt-0.5 size-4 shrink-0" />
                        <span>{testState.message}</span>
                      </p>
                    ) : (
                      <p className="text-sm italic text-warning [html.light_&]:text-amber-700">
                        * Lưu ý: Không chia sẻ 3 key này cho người khác. EventHub chỉ dùng key để tạo và xác minh thanh toán cho sự kiện của bạn.
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={runConnectionTest}
                      disabled={testing}
                      className="org-btn-primary w-full disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {testing ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
                      {testing ? 'Đang kiểm tra kết nối...' : 'Kiểm tra kết nối'}
                    </button>
                  </section>
                </div>

                <WizardFooter onBack={() => setStep(2)} />
              </div>
            )}
              </>
            )}

            {showSavedSettings && (
              <div className="space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-2xl font-bold text-content [html.light_&]:text-[#0D1B2A]">Cấu hình Kênh thu</h2>
                    <p className="mt-2 text-sm text-subtle [html.light_&]:text-slate-600">
                      {isFrozen
                        ? 'Kênh thanh toán đang tạm khóa khẩn cấp. Đơn mới tạm dừng, webhook và đối soát đơn cũ vẫn hoạt động.'
                        : 'Kênh thanh toán của bạn đã sẵn sàng để nhận tiền bán vé'}
                    </p>
                  </div>
                  {isFrozen && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/50 bg-rose-500/15 px-3 py-1 text-xs font-bold text-rose-300 [html.light_&]:bg-rose-50 [html.light_&]:border-rose-300 [html.light_&]:text-rose-700">
                      <AlertCircle className="size-3.5" />
                      TẠM KHÓA KHẨN CẤP
                    </span>
                  )}
                </div>

                {isFrozen && (
                  <div className="rounded-xl border border-rose-400/40 bg-rose-500/10 p-4 text-xs text-rose-200 space-y-1.5 [html.light_&]:bg-rose-50 [html.light_&]:border-rose-300 [html.light_&]:text-rose-800">
                    <p className="font-bold text-sm">Kênh thanh toán đang ở chế độ Tạm khóa khẩn cấp</p>
                    <p>Hệ thống đã dừng tạo đơn thanh toán mới và lệnh chi hoàn tiền mới. Bạn có thể xoay vòng API Key & Checksum Key mới hoặc nhấn &quot;Mở khóa kênh&quot; sau khi đã xử lý bảo mật trên my.payos.vn.</p>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-3 md:gap-4 py-2">
                  <SummaryCard icon={CreditCard} title="Bán vé trả phí" text="Có thể xuất bản sự kiện có bán vé." />
                  <div className="flex justify-center">
                    <ArrowRight className="size-5 shrink-0 rotate-90 md:rotate-0 text-[#E6C17A] [html.light_&]:text-[#B45309]" />
                  </div>
                  <SummaryCard icon={Banknote} title="Nhận doanh thu" text="Tiền được chuyển về ngân hàng đã cấu hình." />
                  <div className="flex justify-center">
                    <ArrowRight className="size-5 shrink-0 rotate-90 md:rotate-0 text-[#E6C17A] [html.light_&]:text-[#B45309]" />
                  </div>
                  <SummaryCard icon={WalletCards} title="Theo dõi giao dịch" text="Giao dịch được ghi nhận trong hệ thống." />
                </div>

                <div className="rounded-xl border border-border-soft/30 bg-panel-soft p-4 text-sm text-content [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200 [html.light_&]:text-[#0D1B2A]">
                  <p className="mb-2 font-bold text-primary [html.light_&]:text-[#B45309]">Kết nối Kênh thu đã lưu</p>
                  <p><span className="font-medium text-muted [html.light_&]:text-slate-500">Ngân hàng:</span> {channel?.bank_name || bankInfo.bank || 'Chưa thiết lập'}</p>
                  <p><span className="font-medium text-muted [html.light_&]:text-slate-500">Số tài khoản:</span> {channel?.bank_account_masked || (bankInfo.accountNumber ? `****${bankInfo.accountNumber.slice(-4)}` : 'Chưa thiết lập')}</p>
                  <p><span className="font-medium text-muted [html.light_&]:text-slate-500">Chủ tài khoản:</span> {channel?.bank_account_holder || bankInfo.accountHolder || 'Chưa thiết lập'}</p>
                  <div className="my-3 border-t border-border-soft/20 [html.light_&]:border-slate-200" />
                  <p><span className="font-medium text-muted [html.light_&]:text-slate-500">Client ID:</span> {safeChannelMeta.merchantId}</p>
                  <p><span className="font-medium text-muted [html.light_&]:text-slate-500">API Key:</span> {channel?.has_api_key ? 'Đã lưu an toàn (mã hóa AES-256)' : 'Chưa cấu hình'}</p>
                  <p><span className="font-medium text-muted [html.light_&]:text-slate-500">Checksum Key:</span> {channel?.has_checksum_key ? 'Đã lưu an toàn (mã hóa AES-256)' : 'Chưa cấu hình'}</p>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button type="button" onClick={() => handleEditSettings(isInboundIdentityLocked ? 3 : 1)} className="org-btn-primary">
                    <CreditCard className="size-4" />
                    {isInboundIdentityLocked ? 'Chỉnh sửa' : 'Cập nhật Kênh thu'}
                  </button>
                  {isFrozen ? (
                    <button type="button" onClick={handleUnfreezeChannel} className="org-btn-secondary border-emerald-400/50 text-emerald-300 [html.light_&]:text-emerald-700">
                      <ShieldCheck className="size-4" />
                      Mở khóa kênh
                    </button>
                  ) : (
                    <button type="button" onClick={handleEmergencyFreeze} className="org-btn-secondary border-amber-400/50 text-amber-300 [html.light_&]:text-amber-700">
                      <AlertCircle className="size-4" />
                      Tạm khóa khẩn cấp
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!restrictions?.disable_channel_allowed}
                    title={restrictions?.disable_channel_allowed ? 'Vô hiệu hóa kênh thanh toán' : 'Bị khóa do đang có sự kiện có phí hoặc giao dịch/hoàn tiền tồn đọng'}
                    onClick={handleDisableChannel}
                    className="org-btn-secondary border-rose-400/40 text-rose-300 disabled:cursor-not-allowed disabled:opacity-45 [html.light_&]:text-rose-700"
                  >
                    Vô hiệu hóa kênh
                  </button>
                  <button type="button" onClick={() => navigate(returnTo || '/organizer/events')} className="org-btn-secondary">
                    {returnTo ? 'Quay lại sự kiện' : 'Đi tới Quản lý sự kiện'}
                  </button>
                </div>
              </div>
            )}
            </div>

            {showSavedSettings && isInboundIdentityLocked && !isFrozen && (
              <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-5 text-xs text-amber-200 space-y-1.5 backdrop-blur-sm shadow-[0_4px_24px_rgba(0,0,0,0.18)] [html.light_&]:bg-amber-50 [html.light_&]:border-amber-300 [html.light_&]:text-amber-900 [html.light_&]:shadow-sm">
                <p className="font-bold text-sm">Chế độ bảo vệ sự kiện đang hoạt động</p>
                {restrictions?.reasons?.map((reason, idx) => (
                  <p key={idx}>• {reason}</p>
                ))}
                {restrictions?.guidance && <p className="pt-1 font-medium">{restrictions.guidance}</p>}
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: KÊNH CHI (PAYOUTS / CHI HỘ HOÀN TIỀN)                               */}
        {/* ========================================================================= */}
        {activeTab === 'payout' && (
          <div className="space-y-6">
            {showSavedPayoutSettings ? (
              <div className="rounded-2xl border border-border-soft/30 bg-surface/80 p-6 shadow-[0_4px_24px_rgba(0,0,0,0.18)] backdrop-blur-sm space-y-6 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:shadow-lg">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-2xl font-bold text-content [html.light_&]:text-[#0D1B2A]">Cấu hình Kênh chi</h2>
                    <p className="mt-2 text-sm text-subtle [html.light_&]:text-slate-600">
                      {isPayoutFrozen
                        ? 'Kênh chi đang tạm khóa khẩn cấp. Lệnh chi hoàn tiền mới tạm dừng.'
                        : 'Kênh chi của bạn đã sẵn sàng để thực hiện lệnh chi hoàn tiền tự động.'}
                    </p>
                  </div>
                  {isPayoutFrozen ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/50 bg-rose-500/15 px-3 py-1 text-xs font-bold text-rose-300 [html.light_&]:bg-rose-50 [html.light_&]:border-rose-300 [html.light_&]:text-rose-700">
                      <AlertCircle className="size-3.5" />
                      TẠM KHÓA KHẨN CẤP
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-success/35 bg-success/15 px-3 py-1 text-xs font-semibold text-success [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-200 [html.light_&]:text-emerald-700">
                      <CheckCircle2 className="size-3.5" />
                      Đang hoạt động
                    </span>
                  )}
                </div>

                {isPayoutIdentityLocked && (
                  <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 text-xs text-amber-200 [html.light_&]:bg-amber-50 [html.light_&]:border-amber-300 [html.light_&]:text-amber-900">
                    Đang có {restrictions?.open_refunds_count || 0} nghĩa vụ hoàn tiền tồn đọng nên Client ID Kênh chi được khóa cố định. Bạn vẫn có thể xoay vòng API Key &amp; Checksum Key mới.
                  </div>
                )}

                <div className="rounded-xl border border-border-soft/30 bg-panel-soft p-4 text-sm text-content space-y-1.5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200 [html.light_&]:text-[#0D1B2A]">
                  <p className="mb-2 font-bold text-primary [html.light_&]:text-[#B45309]">Kết nối Kênh chi đã lưu</p>
                  <p>
                    <span className="font-medium text-muted [html.light_&]:text-slate-500">Trạng thái:</span>{' '}
                    {isPayoutFrozen ? 'Tạm khóa khẩn cấp' : 'Đang hoạt động'}
                  </p>
                  <p>
                    <span className="font-medium text-muted [html.light_&]:text-slate-500">Client ID (Kênh chi):</span>{' '}
                    {safePayoutMeta.merchantId}
                  </p>
                  <p>
                    <span className="font-medium text-muted [html.light_&]:text-slate-500">API Key (Kênh chi):</span>{' '}
                    {channel?.has_payout_api_key ? 'Đã lưu an toàn (mã hóa AES-256)' : 'Chưa cấu hình'}
                  </p>
                  <p>
                    <span className="font-medium text-muted [html.light_&]:text-slate-500">Checksum Key (Kênh chi):</span>{' '}
                    {channel?.has_payout_checksum_key ? 'Đã lưu an toàn (mã hóa AES-256)' : 'Chưa cấu hình'}
                  </p>
                  {serverIp && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border-soft/20 pt-3 [html.light_&]:border-slate-200">
                      <p>
                        <span className="font-medium text-muted [html.light_&]:text-slate-500">IP Outbound riêng:</span>{' '}
                        <strong className="font-mono text-primary font-bold [html.light_&]:text-[#B45309]">{serverIp}</strong>
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(serverIp)
                          toast.success(`Đã sao chép IP gửi đi riêng: ${serverIp}`)
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-3 py-1.5 text-xs font-bold text-[#0D1B2A] hover:opacity-90 transition shadow-sm cursor-pointer"
                      >
                        <Copy className="size-3.5" />
                        Sao chép IP
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setPayoutTestState({ status: 'idle', message: '', balance: null })
                      setIsEditingPayout(true)
                    }}
                    className="org-btn-primary cursor-pointer"
                  >
                    <CreditCard className="size-4" />
                    {isPayoutIdentityLocked ? 'Chỉnh sửa' : 'Cập nhật Kênh chi'}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(returnTo || '/organizer/events')}
                    className="org-btn-secondary cursor-pointer"
                  >
                    {returnTo ? 'Quay lại sự kiện' : 'Đi tới Quản lý sự kiện'}
                  </button>
                </div>
              </div>
            ) : (
            /* Configuration Box */
            <div className="rounded-2xl border border-border-soft/30 bg-surface/80 p-6 shadow-[0_4px_24px_rgba(0,0,0,0.18)] backdrop-blur-sm space-y-6 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:shadow-lg">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-2xl font-bold text-content [html.light_&]:text-[#0D1B2A]">Cấu hình Kênh chi</h2>
                  <p className="mt-1 text-sm text-subtle [html.light_&]:text-slate-600">
                    Cài đặt bộ khóa Kênh chi riêng và làm theo các bước hướng dẫn bên dưới để kích hoạt dịch vụ trên payOS
                  </p>
                </div>
                {(isPayoutActive || isPayoutFrozen) && isEditingPayout && (
                  <button
                    type="button"
                    onClick={() => {
                      setPayoutTestState({ status: 'idle', message: '', balance: null })
                      setIsEditingPayout(false)
                    }}
                    className="org-btn-secondary cursor-pointer"
                  >
                    Quay lại thông tin đã lưu
                  </button>
                )}
              </div>

              {/* Split Grid: Checklist on left, Form on right */}
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(360px,0.85fr)]">
                {/* Left Column: Step by step guide */}
                <section className="space-y-4 rounded-2xl border border-border-soft/30 bg-panel-soft/60 p-5 [html.light_&]:bg-slate-50 [html.light_&]:border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-content [html.light_&]:text-[#0D1B2A]">Hướng dẫn kích hoạt Kênh chi trên payOS</h3>
                      <p className="text-sm text-subtle [html.light_&]:text-slate-600">Chọn từng bước bên dưới để xem hướng dẫn chi tiết.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.open('https://my.payos.vn', '_blank', 'noopener,noreferrer')}
                      className="org-btn-primary text-xs"
                    >
                      Mở PayOS
                      <ExternalLink className="size-3.5" />
                    </button>
                  </div>

                  <ol className="space-y-3">
                    {PAYOS_PAYOUT_GUIDE_STEPS.map((stepItem, index) => {
                      const isSelected = payoutGuideIndex === index
                      return (
                        <li key={stepItem.stepNumber}>
                          <button
                            type="button"
                            onClick={() => setPayoutGuideIndex(index)}
                            className={`w-full rounded-xl border p-4 text-left transition cursor-pointer ${isSelected
                              ? 'border-primary/60 bg-primary/10 shadow-sm [html.light_&]:border-[#C99A47] [html.light_&]:bg-amber-500/10'
                              : 'border-border-soft/25 bg-surface/50 hover:border-primary/30 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:hover:border-[#C99A47]/40'
                              }`}
                          >
                            <div className="flex gap-3">
                              <span
                                className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${isSelected ? 'bg-primary text-slate-950 [html.light_&]:bg-gradient-to-r [html.light_&]:from-[#C99A47] [html.light_&]:to-[#E6C17A] [html.light_&]:text-[#0D1B2A]' : 'bg-border-soft/50 text-content [html.light_&]:bg-slate-200 [html.light_&]:text-slate-700'
                                  }`}
                              >
                                {stepItem.stepNumber}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-sm font-bold text-content [html.light_&]:text-[#0D1B2A]">{stepItem.title}</span>
                                  <span className="rounded-md border border-primary/20 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary [html.light_&]:bg-amber-100 [html.light_&]:border-amber-300 [html.light_&]:text-amber-900">
                                    {stepItem.badge}
                                  </span>
                                </div>
                                <p className="mt-1.5 text-sm leading-relaxed text-subtle [html.light_&]:text-slate-600">{stepItem.detail}</p>

                                {isSelected && (
                                  <>
                                    {stepItem.image && (
                                      <span className="mt-3 block overflow-hidden rounded-lg border border-border-soft/30 bg-surface [html.light_&]:bg-white [html.light_&]:border-slate-200">
                                        <img src={stepItem.image} alt={stepItem.title} className="w-full object-contain" />
                                      </span>
                                    )}
                                    <div className="mt-3 space-y-2 border-t border-border-soft/20 pt-3 [html.light_&]:border-slate-200">
                                    <div className="flex items-start gap-2 rounded-lg bg-surface/80 p-3 text-xs text-subtle [html.light_&]:bg-white [html.light_&]:border [html.light_&]:border-slate-200 [html.light_&]:text-slate-600">
                                      <Info className="mt-0.5 size-4 shrink-0 text-[#E6C17A]" />
                                      <span>{stepItem.note}</span>
                                    </div>

                                    {stepItem.stepNumber === 3 && (
                                      <div className="space-y-2.5 rounded-lg border border-primary/40 bg-primary/10 p-3.5 text-xs [html.light_&]:bg-amber-50 [html.light_&]:border-amber-300">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-content font-medium [html.light_&]:text-[#0D1B2A]">
                                              IP Outbound riêng của Ban tổ chức:{' '}
                                              {serverIp ? (
                                                <strong className="font-mono text-primary font-bold text-sm ml-1 [html.light_&]:text-[#B45309]">{serverIp}</strong>
                                              ) : (
                                                <span className="italic text-subtle ml-1 [html.light_&]:text-slate-500">Đang cấp phát...</span>
                                              )}
                                            </span>
                                          </div>
                                          {serverIp && (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                navigator.clipboard.writeText(serverIp)
                                                toast.success(`Đã sao chép IP gửi đi riêng: ${serverIp}`)
                                              }}
                                              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#C99A47] to-[#E6C17A] px-3 py-1.5 font-bold text-[#0D1B2A] hover:opacity-90 transition shadow-sm cursor-pointer"
                                            >
                                              <Copy className="size-3.5" />
                                              Sao chép IP
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    )}

                                    {stepItem.actionUrl && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          window.open(stepItem.actionUrl, '_blank', 'noopener,noreferrer')
                                        }}
                                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline [html.light_&]:text-[#B45309] cursor-pointer"
                                      >
                                        {stepItem.actionLabel}
                                        <ExternalLink className="size-3" />
                                      </button>
                                    )}
                                    </div>
                                  </>
                                )}
                              </div>
                            </div>
                          </button>
                        </li>
                      )
                    })}
                  </ol>
                </section>

                {/* Right Column: Key Input & Verify Form */}
                <section className="space-y-5 rounded-2xl border border-border-soft/30 bg-surface p-5 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:shadow-sm">
                  <div>
                    <h3 className="text-base font-bold text-content [html.light_&]:text-[#0D1B2A]">
                      Nhập 3 key Kênh chi từ payOS
                    </h3>
                  </div>

                  <div className="space-y-4">
                    {isPayoutIdentityLocked && (
                      <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-3 text-xs text-amber-200 [html.light_&]:bg-amber-50 [html.light_&]:border-amber-300 [html.light_&]:text-amber-900">
                        Đang có {restrictions?.open_refunds_count || 0} nghĩa vụ hoàn tiền tồn đọng nên Client ID Kênh chi được khóa cố định. Bạn vẫn có thể xoay vòng API Key &amp; Checksum Key mới.
                      </div>
                    )}
                    <CredentialField
                      id="payout-client-id"
                      label="Client ID (Kênh chi)"
                      type="password"
                      disabled={isPayoutIdentityLocked}
                      helperText={isPayoutIdentityLocked ? 'Client ID Kênh chi đang khóa cho tới khi hoàn tất các khoản hoàn tiền tồn đọng.' : ''}
                      value={payoutFormData.client_id}
                      badge={channel?.payout_client_id ? 'Đã lưu' : null}
                      placeholder={hasStoredPayoutCredentials ? 'Đã lưu (nhập nếu muốn đổi)' : 'Dán Client ID Kênh chi'}
                      onChange={(value) => setPayoutFormData((prev) => ({ ...prev, client_id: value }))}
                    />
                    <CredentialField
                      id="payout-api-key"
                      label="API Key (Kênh chi)"
                      type="password"
                      value={payoutFormData.api_key}
                      badge={channel?.has_payout_api_key ? 'Đã lưu' : null}
                      placeholder={channel?.has_payout_api_key ? 'Đã lưu (nhập nếu muốn đổi)' : 'Dán API Key Kênh chi'}
                      onChange={(value) => setPayoutFormData((prev) => ({ ...prev, api_key: value }))}
                    />
                    <CredentialField
                      id="payout-checksum-key"
                      label="Checksum Key (Kênh chi)"
                      type="password"
                      value={payoutFormData.checksum_key}
                      badge={channel?.has_payout_checksum_key ? 'Đã lưu' : null}
                      placeholder={channel?.has_payout_checksum_key ? 'Đã lưu (nhập nếu muốn đổi)' : 'Dán Checksum Key Kênh chi'}
                      onChange={(value) => setPayoutFormData((prev) => ({ ...prev, checksum_key: value }))}
                    />
                  </div>

                  {/* Test / Verify Action Button */}
                  <button
                    type="button"
                    onClick={runPayoutConnectionTest}
                    disabled={payoutTesting || (!payoutFormData.client_id.trim() && !hasStoredPayoutCredentials)}
                    className="org-btn-primary w-full disabled:cursor-not-allowed disabled:opacity-50 py-3 font-bold cursor-pointer"
                  >
                    {payoutTesting ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        Đang xác thực Kênh chi với PayOS...
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="size-4" />
                        Kiểm tra kết nối Kênh chi
                      </>
                    )}
                  </button>

                  {/* Feedback Result Display */}
                  {payoutTestState.status === 'success' && (
                    <div className="rounded-xl border border-success/30 bg-success/10 p-4 text-sm text-success space-y-2 [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-200 [html.light_&]:text-emerald-800">
                      <div className="flex items-center gap-2 font-bold">
                        <CheckCircle2 className="size-5" />
                        Kết nối thành công!
                      </div>
                      <p className="text-xs leading-relaxed text-content [html.light_&]:text-slate-700">
                        {payoutTestState.message}
                      </p>
                      {payoutTestState.balance !== undefined && payoutTestState.balance !== null && (
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-content pt-1 [html.light_&]:text-[#0D1B2A]">
                          <Coins className="size-4 text-warning [html.light_&]:text-amber-600" />
                          Số dư ví chi hộ: {Number(payoutTestState.balance).toLocaleString('vi-VN')} VND
                        </div>
                      )}
                    </div>
                  )}

                  {payoutTestState.status === 'error' && (
                    <div className="rounded-xl border border-error/30 bg-error/10 p-4 text-sm text-error space-y-2 [html.light_&]:bg-rose-50 [html.light_&]:border-rose-200 [html.light_&]:text-rose-700">
                      <div className="flex items-center gap-2 font-bold">
                        <AlertCircle className="size-5" />
                        Không thể kết nối Kênh chi
                      </div>
                      <p className="text-xs leading-relaxed">{payoutTestState.message}</p>
                    </div>
                  )}
                </section>
              </div>
            </div>
            )}
          </div>
        )}
      </div>

      {otpModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4">
          <form
            onSubmit={handleConfirmOtpModal}
            className="w-full max-w-md rounded-2xl border border-[#E6C17A]/40 bg-[#0B1628] p-6 ring-1 ring-[#E6C17A]/20 shadow-[0_24px_70px_rgba(0,0,0,0.85)] space-y-4 [html.light_&]:bg-white [html.light_&]:border-slate-200 [html.light_&]:ring-slate-900/5"
          >
            <h3 className="text-lg font-bold text-content [html.light_&]:text-[#0D1B2A]">
              Xác thực OTP bảo mật
            </h3>
            <p className="text-xs leading-relaxed text-subtle [html.light_&]:text-slate-600">
              {otpModal.loading
                ? 'Đang gửi mã OTP đến email đã xác minh của bạn...'
                : `Nhập mã OTP 6 chữ số đã được gửi tới ${otpModal.maskedEmail || 'email tài khoản của bạn'} để xác nhận thay đổi cấu hình thanh toán.`}
            </p>
            <div>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otpModal.otp}
                onChange={(e) => setOtpModal((prev) => ({ ...prev, otp: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                placeholder="Nhập mã OTP 6 số"
                className="w-full rounded-xl border border-border-soft/50 bg-[#12223B] px-4 py-3 text-center font-mono text-lg tracking-[0.4em] text-content outline-none focus:border-[#E6C17A] [html.light_&]:bg-slate-50 [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A]"
                autoFocus
              />
            </div>
            {otpModal.error && (
              <p className="text-xs font-medium text-rose-400 [html.light_&]:text-rose-600">
                {otpModal.error}
              </p>
            )}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setOtpModal((prev) => ({ ...prev, open: false, pendingAction: null, otp: '', error: '' }))}
                className="rounded-xl border border-border-soft/40 px-4 py-2 text-xs font-semibold text-content hover:bg-panel-soft cursor-pointer [html.light_&]:border-slate-300 [html.light_&]:text-slate-700"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={otpModal.loading || otpModal.verifying || otpModal.otp.length !== 6}
                className="org-btn-primary px-5 py-2 text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {otpModal.verifying ? 'Đang xác thực...' : 'Xác nhận OTP'}
              </button>
            </div>
          </form>
        </div>
      )}
    </OrganizerPage>
  )
}

function StepNav({ step, onSelectStep }) {
  return (
    <div className="mb-8 px-1 sm:px-4 pt-1 pb-2">
      <div className="relative flex items-start justify-between">
        {/* Đường line nối các bước */}
        <div className="absolute top-[16px] sm:top-[22px] left-8 sm:left-14 right-8 sm:right-14 -translate-y-1/2 h-[2px] bg-white/10 [html.light_&]:bg-slate-200 z-0 pointer-events-none">
          <div
            className="h-full bg-gradient-to-r from-[#C99A47] to-[#E6C17A] shadow-[0_0_8px_rgba(201,154,71,0.6)] transition-all duration-500"
            style={{ width: `${Math.min(100, Math.max(0, ((step - 1) / (STEP_TITLES.length - 1)) * 100))}%` }}
          />
        </div>

        {STEP_TITLES.map((title, index) => {
          const stepNum = index + 1
          const active = stepNum === step
          const done = stepNum < step
          return (
            <button
              key={title}
              type="button"
              disabled={!done}
              onClick={() => {
                if (done && onSelectStep) {
                  onSelectStep(stepNum)
                }
              }}
              className={`relative z-10 w-16 sm:w-28 flex flex-col items-center gap-1.5 sm:gap-2 transition ${done ? 'cursor-pointer group' : 'cursor-default'}`}
            >
              <div
                className={`grid size-8 sm:size-11 place-items-center rounded-full text-xs sm:text-sm font-bold transition-all duration-300 ${
                  active
                    ? 'bg-gradient-to-r from-[#C99A47] to-[#E6C17A] text-slate-950 shadow-[0_0_20px_rgba(201,154,71,0.5)] scale-105 sm:scale-110'
                    : done
                      ? 'bg-[#0b132b] text-[#E6C17A] border border-[#E6C17A]/40 group-hover:scale-105 group-hover:bg-[#C99A47]/20 group-hover:border-[#E6C17A] [html.light_&]:bg-amber-50 [html.light_&]:text-[#B45309] [html.light_&]:border-[#C99A47]/60'
                      : 'bg-[#0b132b] text-slate-500 border border-white/10 [html.light_&]:bg-slate-100 [html.light_&]:text-slate-400 [html.light_&]:border-slate-300'
                }`}
              >
                {done ? (
                  <Check className="size-4 sm:size-5 text-[#E6C17A] [html.light_&]:text-[#B45309]" />
                ) : (
                  stepNum
                )}
              </div>
              <span
                className={`text-[10px] sm:text-xs md:text-sm font-bold transition-colors text-center leading-tight ${
                  active
                    ? 'text-white drop-shadow-md [html.light_&]:text-[#0D1B2A]'
                    : done
                      ? 'text-[#E6C17A] group-hover:text-[#F3D8A5] [html.light_&]:text-[#B45309]'
                      : 'text-slate-500 [html.light_&]:text-slate-400'
                }`}
              >
                {title}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function WizardFooter({ onBack, onNext, nextLabel = 'Tiếp tục' }) {
  return (
    <div className="flex items-center justify-between border-t border-border-soft/20 pt-5 [html.light_&]:border-slate-200">
      {onBack ? <button type="button" onClick={onBack} className="org-btn-secondary cursor-pointer">Quay lại</button> : <span />}
      {onNext && (
        <button type="button" onClick={onNext} className="org-btn-primary cursor-pointer">
          {nextLabel}
          <ArrowRight className="size-4" />
        </button>
      )}
    </div>
  )
}

function CredentialField({ id, label, value, onChange, placeholder, type = 'text', badge, disabled = false, helperText = '' }) {
  const [showPassword, setShowPassword] = useState(false)
  const isPasswordType = type === 'password'
  const actualType = isPasswordType && showPassword ? 'text' : type

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <label htmlFor={id} className="block text-sm font-semibold text-content [html.light_&]:text-[#0D1B2A]">{label}</label>
        {badge && (
          <span className="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/15 px-2 py-0.5 text-xs font-semibold text-success [html.light_&]:bg-emerald-50 [html.light_&]:border-emerald-200 [html.light_&]:text-emerald-700">
            <CheckCircle2 className="size-3" />
            {badge}
          </span>
        )}
      </div>
      <div className="relative">
        <input
          id={id}
          type={actualType}
          value={value}
          disabled={disabled}
          autoComplete="new-password"
          onPaste={(e) => {
            if (disabled) return
            const pasted = e.clipboardData?.getData('text')
            if (pasted) {
              e.preventDefault()
              onChange(pasted.trim())
            }
          }}
          onChange={(e) => onChange(e.target.value.trim())}
          className="w-full rounded-xl border border-border-soft/40 bg-panel-soft px-4 py-2.5 pr-11 text-sm text-content outline-none placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60 [html.light_&]:bg-white [html.light_&]:border-slate-300 [html.light_&]:text-[#0D1B2A] [html.light_&]:placeholder:text-slate-400 [html.light_&]:focus:border-[#C99A47] [html.light_&]:focus:ring-[#C99A47]/20"
          placeholder={placeholder}
        />
        {isPasswordType && (
          <div className="absolute inset-y-0 right-3 flex items-center text-muted">
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              className="p-1 hover:text-content text-muted transition cursor-pointer [html.light_&]:text-slate-400 [html.light_&]:hover:text-slate-700"
              title={showPassword ? 'Ẩn khóa' : 'Hiện khóa'}
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        )}
      </div>
      {helperText && <p className="mt-1 text-xs text-subtle [html.light_&]:text-slate-500">{helperText}</p>}
    </div>
  )
}

function SummaryCard({ icon: Icon, title, text }) {
  return (
    <div className="flex flex-col items-center text-center px-2">
      <Icon className="mb-2 size-5 text-[#E6C17A]" />
      <p className="font-semibold text-content [html.light_&]:text-[#0D1B2A]">{title}</p>
      <p className="mt-1 text-sm text-subtle [html.light_&]:text-slate-600">{text}</p>
    </div>
  )
}
