import { Eye, Lock, Mail, Phone, User } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { authService } from '@/services/auth.service.js'
import { http } from '@/services/http.js'
import { AuthLogo, AuthShell, Field } from './LoginPage.jsx'
import { GoogleLogin } from '@react-oauth/google'
import { clearAuthSession, getAuthToken, getPostLoginPath, getStoredUser, setAuthSession } from '@/lib/auth.js'
import { getApiMessage } from '@/lib/messages.js'
import { useToast } from '@/providers/ToastProvider.jsx'
import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { TurnstileWidget } from '@/components/TurnstileWidget.jsx'

export function RegisterPage() {
    const { isEnglish, language } = useLanguage()
    const toast = useToast()
    const navigate = useNavigate()
    const [searchParams] = useSearchParams()
    const [form, setForm] = useState(() => ({
        full_name: '',
        email: searchParams.get('email') || '',
        phone: '',
        password: '',
        confirmPassword: '',
    }))
    const [error, setError] = useState('')
    const [success, setSuccess] = useState(false)
    const [loading, setLoading] = useState(false)
    const [captchaToken, setCaptchaToken] = useState(null)
    const [captchaSiteKey, setCaptchaSiteKey] = useState(null)
    const [captchaConfirmedTick, setCaptchaConfirmedTick] = useState(false)
    const [showCaptcha, setShowCaptcha] = useState(() => Boolean(import.meta.env.VITE_TURNSTILE_SITE_KEY))
    const [captchaResetKey, setCaptchaResetKey] = useState(0)

    useEffect(() => {
        let active = true
        http.get('/auth/captcha-config')
            .then((res) => {
                if (!active) return
                const cfg = res.data?.data
                if (cfg?.secretConfigured) {
                    setShowCaptcha(true)
                }
                if (cfg?.siteKey) {
                    setCaptchaSiteKey(cfg.siteKey)
                }
            })
            .catch(() => {})
        return () => { active = false }
    }, [])

    useEffect(() => {
        const token = getAuthToken()
        if (!token) return

        try {
            const user = getStoredUser()
            navigate(getPostLoginPath(user, '/'), { replace: true })
        } catch {
            clearAuthSession()
        }
    }, [navigate])

    const handleRegister = async (e) => {
        e.preventDefault()
        setError('')

        if (form.password !== form.confirmPassword) {
            const message = 'Mật khẩu xác nhận không khớp.'
            setError(message)
            toast.error(message)
            return
        }

        if (form.password.length < 8 || !/[a-z]/.test(form.password) || !/[A-Z]/.test(form.password) || !/\d/.test(form.password) || !/[^a-zA-Z\d]/.test(form.password)) {
            const message = 'Mật khẩu chưa đủ mạnh. Yêu cầu ít nhất 8 ký tự, bao gồm chữ hoa, thường, số và ký tự đặc biệt.'
            setError(message)
            toast.error(message)
            return
        }

        if (showCaptcha && (!captchaToken || !captchaConfirmedTick)) {
            const message = 'Vui lòng hoàn tất xác thực Cloudflare Turnstile và tick vào ô xác nhận.'
            setError(message)
            toast.error(message)
            return
        }

        setLoading(true)
        try {
            // BE validation: full_name (required), email, password, phone (optional)
            await authService.register({
                full_name: form.full_name,
                email: form.email,
                password: form.password,
                phone: form.phone || undefined,
                ...(captchaToken ? { captcha_token: captchaToken } : {}),
            })
            setSuccess(true)
            toast.success('Đăng ký thành công. Vui lòng kiểm tra email để xác thực tài khoản.')
        } catch (err) {
            const apiError = err.response?.data
            if (apiError?.errorCode === 'CAPTCHA_REQUIRED' || apiError?.data?.requireCaptcha) {
                if (apiError?.data?.turnstileSiteKey) {
                    setCaptchaSiteKey(apiError.data.turnstileSiteKey)
                }
                setShowCaptcha(true)
                setCaptchaToken(null)
                setCaptchaConfirmedTick(false)
                setCaptchaResetKey((k) => k + 1)
            }
            let message
            // Handle Zod validation errors (array of issues)
            if (apiError?.errors && Array.isArray(apiError.errors)) {
                message = apiError.errors.map(e => e.message).join(', ')
            } else {
                message = getApiMessage(err, 'Đăng ký không thành công. Vui lòng thử lại.')
            }
            setError(message)
            toast.error(message)
        } finally {
            setLoading(false)
        }
    }

    const handleGoogleSuccess = async (credentialResponse) => {
        setError('')
        if (showCaptcha && (!captchaToken || !captchaConfirmedTick)) {
            const message = 'Vui lòng hoàn tất xác thực Cloudflare Turnstile và tick vào ô xác nhận.'
            setError(message)
            toast.error(message)
            return
        }

        setLoading(true)
        try {
            const res = await authService.googleLogin(credentialResponse.credential)
            const { accessToken, user } = res.data
            setAuthSession({ accessToken, user, remember: true })
            toast.success('Đăng nhập Google thành công.')
            window.location.href = getPostLoginPath(user)
        } catch (err) {
            const message = getApiMessage(err, 'Đăng ký bằng Google thất bại.')
            setError(message)
            toast.error(message)
        } finally {
            setLoading(false)
        }
    }

    if (success) {
        return (
            <AuthShell>
                <div className="force-dark glass-panel mx-auto w-full max-w-lg rounded-lg p-7 shadow-2xl text-center">
                    <AuthLogo />
                    <div className="mb-6 mt-6 inline-flex size-20 items-center justify-center rounded-full bg-success/20 text-success">
                        <Mail className="size-10" />
                    </div>
                    <h1 className="font-display text-3xl font-extrabold text-primary">
                        Đăng ký thành công!
                    </h1>
                    <p className="mt-4 text-muted text-lg">
                        Một email xác thực đã được gửi đến <strong>{form.email}</strong>.
                        Vui lòng kiểm tra hộp thư và click vào link để kích hoạt tài khoản.
                    </p>
                    <div className="mt-8">
                        <Link
                            to="/login"
                            className="btn-gold-primary inline-flex w-full items-center justify-center py-3.5 text-[15px] font-bold shadow-md transition-all hover:brightness-110 active:scale-95 cursor-pointer"
                            style={{ background: 'linear-gradient(135deg, #C99A47, #E6C17A)', color: '#0D1B2A' }}
                        >
                            Quay lại đăng nhập
                        </Link>
                    </div>
                </div>
            </AuthShell>
        )
    }

    return (
        <AuthShell>
            <div className="force-dark glass-panel relative overflow-hidden mx-auto w-full max-w-xl rounded-[20px] sm:rounded-[24px] border-primary/20 p-5 sm:p-8 shadow-[0_8px_32px_0_rgba(6,182,212,0.15)]">
                <div className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_50%_-20%,_var(--color-primary)_0%,_transparent_50%)] opacity-20" />
                <div className="text-center">
                    <h1 className="font-display text-3xl font-extrabold text-white">
                        {isEnglish ? 'Create Account' : 'Tạo tài khoản'}
                    </h1>
                    <p className="mt-3 text-sm font-medium text-slate-300">
                        {isEnglish
                            ? 'Customer account to book tickets, save favorites, and track orders'
                            : 'Tài khoản khách hàng để mua vé, lưu yêu thích và theo dõi đơn'}
                    </p>
                </div>
                <div className="mt-6 flex w-full justify-center overflow-hidden rounded-sm">
                    <GoogleLogin
                        onSuccess={handleGoogleSuccess}
                        onError={() => {
                            const message = isEnglish ? 'Google sign-in failed.' : 'Đăng nhập Google thất bại.'
                            setError(message)
                            toast.error(message)
                        }}
                        theme="outline"
                        size="large"
                        text="continue_with"
                        shape="rectangular"
                        locale={language === 'en' ? 'en' : 'vi'}
                    />
                </div>
                <div className="my-5 flex items-center gap-3 text-xs uppercase tracking-widest text-muted">
                    <span className="h-px flex-1 bg-border-soft" />
                    {isEnglish ? 'or email' : 'hoặc email'}
                    <span className="h-px flex-1 bg-border-soft" />
                </div>
                <form className="space-y-4" onSubmit={handleRegister}>
                    <Field
                        icon={User}
                        label={isEnglish ? 'Full Name' : 'Họ và tên'}
                        placeholder={isEnglish ? 'John Doe' : 'Nguyễn Văn A'}
                        required
                        value={form.full_name}
                        onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                    />
                    <Field
                        icon={Mail}
                        label="Email"
                        placeholder="alex@example.com"
                        type="email"
                        required
                        value={form.email}
                        onChange={(e) => setForm({ ...form, email: e.target.value })}
                    />
                    <Field
                        icon={Phone}
                        label={isEnglish ? 'Phone Number' : 'Số điện thoại'}
                        placeholder="0901 234 567"
                        type="tel"
                        value={form.phone}
                        onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    />
                    <div className="grid gap-4 md:grid-cols-2">
                        <div>
                            <Field
                                icon={Lock}
                                label={isEnglish ? 'Password' : 'Mật khẩu'}
                                placeholder="••••••••"
                                type="password"
                                trailing={Eye}
                                required
                                value={form.password}
                                onChange={(e) => setForm({ ...form, password: e.target.value })}
                            />
                            <PasswordStrength password={form.password} isEnglish={isEnglish} />
                        </div>
                        <Field
                            icon={Lock}
                            label={isEnglish ? 'Confirm Password' : 'Xác nhận mật khẩu'}
                            placeholder="••••••••"
                            type="password"
                            trailing={Eye}
                            required
                            value={form.confirmPassword}
                            onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
                        />
                    </div>

                    {showCaptcha && (
                        <div className="space-y-2 pt-1">
                            <TurnstileWidget
                                siteKey={captchaSiteKey}
                                action="register"
                                resetKey={captchaResetKey}
                                onVerify={(token) => setCaptchaToken(token)}
                                onExpire={() => setCaptchaToken(null)}
                                onError={() => setCaptchaToken(null)}
                            />
                            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border-soft bg-white/5 px-3.5 py-2.5 text-left text-xs text-slate-200 hover:border-primary/40">
                                <input
                                    type="checkbox"
                                    checked={captchaConfirmedTick}
                                    onChange={(e) => setCaptchaConfirmedTick(e.target.checked)}
                                    className="mt-0.5 size-4 shrink-0 accent-[#C99A47]"
                                />
                                <span>
                                    {isEnglish
                                        ? 'I confirm I am not a robot.'
                                        : 'Tôi xác nhận tôi không phải người máy.'}
                                </span>
                            </label>
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading || (showCaptcha && (!captchaToken || !captchaConfirmedTick))}
                        className="btn-gold-primary w-full py-3.5 text-[15px] font-bold shadow-md transition-all hover:brightness-110 active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        style={{ background: 'linear-gradient(135deg, #C99A47, #E6C17A)', color: '#0D1B2A' }}
                    >
                        {loading ? (isEnglish ? 'Processing...' : 'Đang xử lý...') : (isEnglish ? 'Sign Up' : 'Đăng ký')}
                    </button>
                </form>
                <p className="mt-6 text-center text-muted">
                    {isEnglish ? 'Already have an account?' : 'Đã có tài khoản?'}{' '}
                    <Link to="/login" className="ml-1 font-bold text-primary hover:text-white transition-colors">
                        {isEnglish ? 'Sign In' : 'Đăng nhập'}
                    </Link>
                </p>
            </div>
        </AuthShell>
    )
}

export function PasswordStrength({ password, isEnglish = false }) {
    if (!password) return null

    let score = 0
    if (password.length >= 8) score++
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++
    if (/\d/.test(password)) score++
    if (/[^a-zA-Z\d]/.test(password)) score++

    const getStrengthLabel = () => {
        if (score === 0 || score === 1) return { text: isEnglish ? 'Weak' : 'Yếu', color: 'bg-error', textColor: 'text-error' }
        if (score === 2) return { text: isEnglish ? 'Medium' : 'Trung bình', color: 'bg-orange-500', textColor: 'text-orange-500' }
        if (score === 3) return { text: isEnglish ? 'Good' : 'Khá', color: 'bg-blue-500', textColor: 'text-blue-500' }
        return { text: isEnglish ? 'Strong' : 'Mạnh', color: 'bg-success', textColor: 'text-success' }
    }

    const strength = getStrengthLabel()

    return (
        <div className="mt-3 space-y-2">
            <div className="flex gap-1">
                {[1, 2, 3, 4].map((step) => (
                    <div
                        key={step}
                        className={`h-1 w-full rounded-full transition-colors ${score >= step ? strength.color : 'bg-border-soft'
                            }`}
                    />
                ))}
            </div>
            <p className={`text-xs font-medium ${strength.textColor}`}>
                Mức độ: {strength.text}
            </p>
        </div>
    )
}
