import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import AdminShell from './components/AdminShell';
import ProtectedRoute from './components/ProtectedRoute';
import DashboardPage from './pages/DashboardPage';
import HelperDetailsPage from './pages/HelperDetailsPage';
import HelperAgreementsPage from './pages/HelperAgreementsPage';
import LoginPage from './pages/LoginPage';
import HelpersPage from './pages/ProvidersPage';
import ServiceBulkImagesPage from './pages/ServiceBulkImagesPage';
import ServiceDetailsPage from './pages/ServiceDetailsPage';
import ServicesPage from './pages/ServicesPage';
import CustomersPage from './pages/CustomersPage';
import CustomerDetailsPage from './pages/CustomerDetailsPage';
import RewardsPage from './pages/RewardsPage';
import SupportTicketsPage from './pages/SupportTicketsPage';
import SupportKnowledgePage from './pages/SupportKnowledgePage';
import SystemLogsPage from './pages/SystemLogsPage';
import CustomerMessagesPage from './pages/CustomerMessagesPage';
import HelperMessagesPage from './pages/HelperMessagesPage';
import WhatsAppMessagesPage from './pages/WhatsAppMessagesPage';
import PaystackDemoUploadPage from './pages/PaystackDemoUploadPage';
import BakayiseCallbackPage from './pages/BakayiseCallbackPage';

function BakayiseAccountLinkRedirect() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('bakayiseAccountAction') !== 'link' || location.pathname === '/login') return;
    const returnTo = `${location.pathname}${location.search.replace(/([?&])bakayiseAccountAction=link(&|$)/, '$1').replace(/[?&]$/, '')}`;
    const next = new URLSearchParams({ bakayiseAccountAction: 'link', returnTo: returnTo || '/dashboard' });
    navigate(`/login?${next.toString()}`, { replace: true });
  }, [location.pathname, location.search, navigate]);
  return null;
}

export default function App() {
  return (
    <>
    <BakayiseAccountLinkRedirect />
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/auth/bakayise/callback" element={<BakayiseCallbackPage />} />

      <Route
        element={
          <ProtectedRoute>
            <AdminShell />
          </ProtectedRoute>
        }
      >
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/helpers" element={<HelpersPage />} />
        <Route path="/helpers/:helperId" element={<HelperDetailsPage />} />
        <Route path="/helpers/:helperId/messages" element={<HelperMessagesPage />} />
        <Route path="/services" element={<ServicesPage />} />
        <Route path="/services/bulk-images" element={<ServiceBulkImagesPage />} />
        <Route path="/services/:serviceId" element={<ServiceDetailsPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/customers/:customerId" element={<CustomerDetailsPage />} />
        <Route path="/customers/:customerId/messages" element={<CustomerMessagesPage />} />
        <Route path="/messages" element={<WhatsAppMessagesPage />} />
        <Route path="/helper-agreements" element={<HelperAgreementsPage />} />
        <Route path="/rewards" element={<RewardsPage />} />
        <Route path="/support" element={<SupportTicketsPage />} />
        <Route path="/support/knowledge" element={<SupportKnowledgePage />} />
        <Route path="/paystack-demo" element={<PaystackDemoUploadPage />} />
        <Route path="/logs" element={<SystemLogsPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
    </>
  );
}
