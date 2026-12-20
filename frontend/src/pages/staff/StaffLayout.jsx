import { BarChart3, CalendarCheck, Cpu, LayoutDashboard, QrCode, Ticket, UserCircle, UserPlus } from 'lucide-react'
import { getStoredUser, getUserRoles, isAdminUser } from '@/lib/auth.js'
import { ProfileAvatar } from '@/pages/shared/ProfileAvatar.jsx'
import { RolePortalLayout } from '@/pages/shared/RolePortalLayout.jsx'

const navSections = [
  {
    label: 'Tổng quan',
    items: [
      { label: 'Tổng quan', to: '/staff', icon: LayoutDashboard, end: true },
      { label: 'Sự kiện được giao', to: '/staff/events', icon: CalendarCheck },
    ],
  },
  {
    label: 'Soát vé',
    items: [
      { label: 'Đặt vé trực tiếp', to: '/staff/direct-booking', icon: Ticket },
      { label: 'Quét vé bằng mã QR', to: '/staff/qr-check-in', icon: QrCode },
      { label: 'Soát vé thủ công', to: '/staff/manual-check-in', icon: UserPlus },
      { label: 'Thiết bị IoT', to: '/staff/devices', icon: Cpu },
      { label: 'Thống kê soát vé', to: '/staff/check-in-count', icon: BarChart3 },
    ],
  },
]

export function StaffLayout() {
  const user = parseStoredUser()
  const roles = getUserRoles(user)
  const isAllowed = !isAdminUser(user) && roles.includes('staff')
  const bottomItems = [
    { label: 'Hồ sơ', to: '/staff/profile', icon: UserCircle },
  ]

  return (
    <RolePortalLayout
      user={user}
      isAllowed={isAllowed}
      portalRole="STAFF"
      portalLabel="Cổng nhân sự"
      roleLabel="Nhân viên"
      profileTo="/staff/profile"
      navSections={navSections}
      bottomItems={bottomItems}
      avatar={
        <ProfileAvatar
          sources={user?.avatar_url}
          name={user?.full_name || user?.email || 'Nhân sự'}
          alt="Ảnh đại diện nhân viên"
          className="size-8 sm:size-8.5"
          fallback="ST"
        />
      }
    />
  )
}

function parseStoredUser() {
  return getStoredUser()
}

