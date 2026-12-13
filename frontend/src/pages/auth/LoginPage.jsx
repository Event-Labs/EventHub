import { Eye, Lock, Mail, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  clearAuthSession,
  clearRememberedEmail,
  getAuthToken,
  getPostLoginPath,
  getRememberedEmail,
  getRememberLoginPreference,
  getStoredUser,
  setAuthSession,
  setRememberedEmail,
  setRememberLoginPreference,
} from '@/lib/auth.js'
import { authService } from '@/services/auth.service.js'
import { GoogleLogin } from '@react-oauth/google'
import { LockedAccountModal } from '@/components/LockedAccountModal'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import logoSrc from '@/assets/eventhub-logo.webp'

export function LoginPage() {
  const { isEnglish, language } = useLanguage()
  const toast = useToast()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [form, setForm] = useState(() => ({
    email: getRememberedEmail() || '',
    password: '',
  }))
  const [rememberLogin, setRememberLogin] = useState(() => {
    const rememberedEmail = getRememberedEmail()
    if (rememberedEmail) return true
    return getRememberLoginPreference()
  })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [lockModalOpen, setLockModalOpen] = useState(false)
  const [lockData, setLockData] = useState(null)
  const [otpStep, setOtpStep] = useState(null)
  const [otp, setOtp] = useState('')
  const loginPendingRef = useRef(false)
  const otpPendingRef = useRef(false)

  const handleRememberChange = (checked) => {
    setRememberLogin(checked)
    setRememberLoginPreference(checked)
    if (!checked) {
      clearRememberedEmail()
    } else if (form.email) {
      setRememberedEmail(form.email)
    }
  }

  useEffect(() => {
    const handleLockEvent = (e) => {
      setLockData(e.detail);
      setLockModalOpen(true);
    };
    window.addEventListener('account-locked', handleLockEvent);

    const storedLockInfo = sessionStorage.getItem('eventhub-lock-info')
    if (storedLockInfo) {
      try {
        const parsed = JSON.parse(storedLockInfo)
        if (parsed) {
          setLockData(parsed)
          setLockModalOpen(true)
        }
      } catch (err) {
        sessionStorage.removeItem('eventhub-lock-info')
      }
    }

    return () => window.removeEventListener('account-locked', handleLockEvent);
  }, []);

  useEffect(() => {
    const token = getAuthToken()
    if (!token) return

    try {
      const user = getStoredUser()
      navigate(getPostLoginPath(user, searchParams.get('redirect') || '/'), {
        replace: true,
      })
    } catch {
      clearAuthSession()
    }
  }, [navigate, searchParams])

  const login = async () => {
    if (loginPendingRef.current) return
    loginPendingRef.current = true
    setError('')
    setLoading(true)
    try {
      const res = await authService.login({
        email: form.email,
        password: form.password,
        remember: rememberLogin,
      })
      if (res.data?.requiresTwoFactor) {
        setOtpStep(res.data)
        setOtp('')
        toast.success(`Mã OTP đã được gửi đến ${res.data.email || 'email tài khoản'}.`)
        return
      }
      const { accessToken, user } = res.data
      setAuthSession({ accessToken, user, remember: rememberLogin, email: form.email })
      toast.success('Đăng nhập thành công.')
      navigate(getPostLoginPath(user, searchParams.get('redirect') || '/'))
    } catch (err) {
      const errorData = err.response?.data;
      if (err.response?.status === 403 && (errorData?.errorCode === 'ACCOUNT_LOCKED' || errorData?.error === 'ACCOUNT_LOCKED')) {
        setLockData(errorData.data || errorData);
        setLockModalOpen(true);
        return
      }
      const message = getApiMessage(err, 'Đăng nhập không thành công. Vui lòng kiểm tra lại thông tin.')
      setError(message)
      toast.error(message)
    } finally {
      loginPendingRef.current = false
      setLoading(false)
    }
  }

  const verifyOtp = async () => {
    if (!otpStep?.challengeId) return
    if (otpPendingRef.current) return
    otpPendingRef.current = true

    setError('')
    setLoading(true)
    try {
      const res = await authService.verifyLoginOtp({
        challengeId: otpStep.challengeId,
        otp,
        remember: rememberLogin,
      })
      const { accessToken, user } = res.data
      setAuthSession({
        accessToken,
        user,
        remember: rememberLogin,
        email: form.email || otpStep?.email || user?.email,
      })
      setOtpStep(null)
      setOtp('')
      toast.success('Xác thực OTP thành công.')
      navigate(getPostLoginPath(user, searchParams.get('redirect') || '/'))
    } catch (err) {
      const message = getApiMessage(err, 'Mã OTP không hợp lệ hoặc đã hết hạn.')
      setError(message)
      toast.error(message)
    } finally {
      otpPendingRef.current = false
      setLoading(false)
    }
  }

  const handleGoogleSuccess = async (credentialResponse) => {
    setError('')
    setLoading(true)
    try {
      const res = await authService.googleLogin(credentialResponse.credential, rememberLogin)
      if (res.data?.requiresTwoFactor) {
        setOtpStep(res.data)
        setOtp('')
        toast.success(`Mã OTP đã được gửi đến ${res.data.email || 'email tài khoản'}.`)
        return
      }
      const { accessToken, user } = res.data
      setAuthSession({ accessToken, user, remember: rememberLogin, email: user?.email })
      toast.success('Đăng nhập Google thành công.')
      navigate(getPostLoginPath(user, searchParams.get('redirect') || '/'))
    } catch (err) {
      const errorData = err.response?.data;
      if (err.response?.status === 403 && (errorData?.errorCode === 'ACCOUNT_LOCKED' || errorData?.error === 'ACCOUNT_LOCKED')) {
        // Ưu tiên lấy data chi tiết từ response
        const lockInfo = errorData.data || errorData;
        setLockData(lockInfo);
        setLockModalOpen(true);
        // Xoá thông báo lỗi thông thường để không bị hiển thị cùng lúc
        setError('');
        return;
      }
      const message = getApiMessage(err, 'Đăng nhập Google thất bại.')
      setError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthShell>
      <div className="force-dark glass-panel relative overflow-hidden mx-auto w-full max-w-md rounded-[20px] sm:rounded-[24px] border-primary/20 p-5 sm:p-8 shadow-[0_8px_32px_0_rgba(6,182,212,0.15)]">
        <div className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_50%_-20%,_var(--color-primary)_0%,_transparent_50%)] opacity-20" />
        <div className="text-center">
          <h1 className="font-display text-3xl font-extrabold text-white">
            {isEnglish ? 'Sign In' : 'Đăng nhập'}
          </h1>
          <p className="mt-3 text-sm font-medium text-slate-300">
            {isEnglish
              ? 'Sign in to continue booking tickets and managing events'
              : 'Đăng nhập để tiếp tục đặt vé và quản lý sự kiện'}
          </p>
        </div>
        <div className="group relative mt-6 w-full cursor-pointer overflow-hidden rounded-full focus-within:ring-2 focus-within:ring-[#E6C17A]/50">
          <div
            aria-hidden="true"
            className="pointer-events-none flex h-12 w-full items-center justify-center gap-3 rounded-full border border-[#E6C17A]/35 bg-white/[0.06] px-5 text-[15px] font-semibold text-white shadow-sm backdrop-blur-md transition-all duration-200 group-hover:border-[#E6C17A]/70 group-hover:bg-white/[0.11] group-hover:shadow-[0_0_20px_rgba(201,154,71,0.2)]"
          >
            <svg className="size-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
            <span>{isEnglish ? 'Continue with Google' : 'Đăng nhập bằng Google'}</span>
          </div>
          <div className="absolute inset-0 z-10 flex items-center justify-center opacity-[0.001] [&>div]:scale-y-125">
            <GoogleLogin
              onSuccess={handleGoogleSuccess}
              onError={() => {
                const message = isEnglish ? 'Google sign-in failed. Please try again.' : 'Đăng nhập Google thất bại. Vui lòng thử lại.'
                setError(message)
                toast.error(message)
              }}
              theme="filled_black"
              size="large"
              text="continue_with"
              shape="pill"
              width="400"
              locale={language === 'en' ? 'en' : 'vi'}
            />
          </div>
        </div>
        <div className="my-5 flex items-center gap-3 text-xs uppercase tracking-widest text-muted">
          <span className="h-px flex-1 bg-border-soft" />
          {isEnglish ? 'or email' : 'hoặc email'}
          <span className="h-px flex-1 bg-border-soft" />
        </div>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (otpStep) {
              verifyOtp()
            } else {
              login()
            }
          }}
        >
          {otpStep ? (
            <>
              <div className="rounded-md border border-primary/30 bg-primary/10 p-4 text-sm text-content">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
                  <div>
                    <p className="font-bold">{isEnglish ? 'Two-Factor Authentication' : 'Xác thực 2 lớp'}</p>
                    <p className="mt-1 text-muted">
                      {isEnglish
                        ? `Enter the 6-digit OTP code sent to ${otpStep.email || 'your account email'}.`
                        : `Nhập mã OTP 6 số đã gửi đến ${otpStep.email || 'email tài khoản'}.`}
                    </p>
                  </div>
                </div>
              </div>
              <Field
                icon={ShieldCheck}
                label={isEnglish ? 'OTP Code' : 'Mã OTP'}
                placeholder="123456"
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                autoComplete="one-time-code"
                value={otp}
                onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
              />
              <button
                type="submit"
                disabled={loading || otp.length !== 6}
                className="btn-gold-primary w-full py-3.5 text-[15px] font-bold shadow-md transition-all hover:brightness-110 active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ background: 'linear-gradient(135deg, #C99A47, #E6C17A)', color: '#0D1B2A' }}
              >
                {loading ? (isEnglish ? 'Processing...' : 'Đang xử lý...') : (isEnglish ? 'Verify OTP' : 'Xác thực OTP')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOtpStep(null)
                  setOtp('')
                  setError('')
                }}
                className="text-sm font-bold text-primary hover:underline"
              >
                {isEnglish ? 'Sign in with a different account' : 'Đăng nhập bằng tài khoản khác'}
              </button>
            </>
          ) : (
            <>
              <Field
                icon={Mail}
                label="Email"
                placeholder="alex@example.com"
                type="email"
                required
                autoComplete="email"
                value={form.email}
                onChange={(event) => setForm({ ...form, email: event.target.value })}
              />
              <Field
                icon={Lock}
                label={isEnglish ? 'Password' : 'Mật khẩu'}
                placeholder="••••••••"
                type="password"
                trailing={Eye}
                required
                autoComplete="current-password"
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
              />
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="rememberLogin"
                  className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-slate-300 hover:text-white transition-colors select-none"
                >
                  <input
                    id="rememberLogin"
                    type="checkbox"
                    checked={rememberLogin}
                    onChange={(event) => handleRememberChange(event.target.checked)}
                    className="size-4.5 rounded border border-white/20 bg-slate-900/60 accent-[#C99A47] cursor-pointer transition-all focus:ring-2 focus:ring-[#C99A47]/40"
                  />
                  <span>{isEnglish ? 'Remember me' : 'Ghi nhớ đăng nhập'}</span>
                </label>
                <Link
                  to="/forgot-password"
                  className="text-sm font-bold text-white hover:text-slate-300 transition-colors"
                >
                  {isEnglish ? 'Forgot Password?' : 'Quên mật khẩu?'}
                </Link>
              </div>
              <button
                type="submit"
                disabled={loading || (otpStep && otp.length !== 6)}
                className="btn-gold-primary w-full py-3.5 text-[15px] font-bold shadow-md transition-all hover:brightness-110 active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ background: 'linear-gradient(135deg, #C99A47, #E6C17A)', color: '#0D1B2A' }}
              >
                {loading
                  ? (isEnglish ? 'Signing in...' : 'Đang đăng nhập...')
                  : (otpStep
                      ? (isEnglish ? 'Verify OTP' : 'Xác thực OTP')
                      : (isEnglish ? 'Sign In' : 'Đăng nhập'))}
              </button>
            </>
          )}
        </form>
        <p className="mt-6 text-center text-muted">
          {isEnglish ? "Don't have an account?" : 'Chưa có tài khoản?'}
          <Link
            to="/register"
            className="ml-2 font-bold text-primary hover:text-white transition-colors"
          >
            {isEnglish ? 'Create an account now' : 'Tạo tài khoản ngay'}
          </Link>
        </p>
      </div>
      <LockedAccountModal
        open={lockModalOpen}
        lockData={lockData}
        onLogout={() => {
          setLockModalOpen(false);
          setLockData(null);
          sessionStorage.removeItem('eventhub-lock-info');
        }}
      />
    </AuthShell>
  )
}

export function AuthLogo() {
  return (
    <img
      src={logoSrc}
      alt="EventHub"
      className="mx-auto h-12 w-[212px] object-cover object-center mix-blend-screen"
    />
  )
}

export function AuthShell({ children }) {
  useEffect(() => {
    document.documentElement.classList.remove('light')
  }, [])

  return (
    <div className="force-dark relative flex flex-col items-center justify-start px-4 pt-2 sm:pt-4 pb-16 sm:pb-12">
      <div className="relative z-10 w-full">{children}</div>
    </div>
  )
}

export function Field({ icon: Icon, trailing: Trailing, label, ...props }) {
  const [showPassword, setShowPassword] = useState(false)
  const isPassword = props.type === 'password'

  return (
    <label className="block space-y-2">
      <span className="mb-2 inline-block text-sm font-bold text-white">{label}</span>
      <div className="relative">
        {Icon && (
          <Icon className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-slate-400" />
        )}
        <input
          {...props}
          type={isPassword ? (showPassword ? 'text' : 'password') : props.type}
          className={`cosmic-input ${Icon ? '!pl-12' : '!pl-4'} ${Trailing || isPassword ? '!pr-12' : '!pr-4'} ${props.className || ''}`}
          style={{
            paddingLeft: Icon ? '3rem' : '1rem',
            paddingRight: (Trailing || isPassword) ? '3rem' : '1rem',
            ...props.style,
          }}
        />
        {isPassword && Trailing && (
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-primary outline-none transition-colors"
          >
            <Trailing className="size-5" />
          </button>
        )}
      </div>
    </label>
  )
}
