import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthGuard } from '@/features/auth/auth-guard';
import { CompanyRoom } from '@/pages/CompanyRoom';
import { Dashboard } from '@/pages/Dashboard';
import { Settings } from '@/pages/Settings';

export function App() {
  return (
    <BrowserRouter>
      <AuthGuard>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/company/:slug" element={<CompanyRoom />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthGuard>
    </BrowserRouter>
  );
}
