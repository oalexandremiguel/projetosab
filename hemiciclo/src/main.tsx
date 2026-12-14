import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './index.css'
import { AuthProvider, RequireAuth } from './lib/auth'
import { loadQueue } from './lib/offline'
import { OperadorPage, OverlayPage, SalaPage } from './displays/DisplayPages'
import { LoginPage, ResetPasswordPage } from './pages/Login'
import { HomePage } from './pages/Home'
import { AssemblyPage } from './pages/Assembly'
import { SessionPrepPage } from './pages/SessionPrep'
import { MesaPage } from './pages/Mesa'
import { ReportPage } from './pages/Report'
import { AdminPage } from './pages/Admin'

const isDisplay = /^\/(sala|overlay|operador)\//.test(location.pathname.slice(import.meta.env.BASE_URL.length - 1))
if (!isDisplay) {
  void loadQueue()
  // PWA: a Mesa funciona sem rede depois de aberta uma vez
  import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true })).catch(() => {})
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <Routes>
        <Route path="/sala/:token" element={<SalaPage />} />
        <Route path="/overlay/:token" element={<OverlayPage />} />
        <Route path="/operador/:token" element={<OperadorPage />} />
        <Route
          path="/*"
          element={
            <AuthProvider>
              <Routes>
                <Route path="/entrar" element={<LoginPage />} />
                <Route path="/definir-palavra-passe" element={<ResetPasswordPage />} />
                <Route path="/" element={<RequireAuth><HomePage /></RequireAuth>} />
                <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
                <Route path="/a/:slug" element={<RequireAuth><AssemblyPage /></RequireAuth>} />
                <Route path="/a/:slug/s/:id" element={<RequireAuth><SessionPrepPage /></RequireAuth>} />
                <Route path="/a/:slug/s/:id/mesa" element={<RequireAuth><MesaPage /></RequireAuth>} />
                <Route path="/a/:slug/s/:id/relatorio" element={<RequireAuth><ReportPage /></RequireAuth>} />
              </Routes>
            </AuthProvider>
          }
        />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
)
