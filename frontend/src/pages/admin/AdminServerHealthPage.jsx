import { useLanguage } from '@/i18n/LanguageContext.jsx'
import { Page } from './AdminComponents.jsx'
import { ServerHealthMonitor } from './ServerHealthMonitor.jsx'

export function AdminServerHealthPage() {
  const { isEnglish } = useLanguage()

  return (
    <Page title={isEnglish ? 'Server Health' : 'Giám sát Server'}>
      <ServerHealthMonitor />
    </Page>
  )
}

