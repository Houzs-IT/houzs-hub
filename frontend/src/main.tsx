import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import BoardPage from "./pages/tickets/BoardPage";
import IssuePage from "./pages/tickets/IssuePage";
import AccountPage from "./pages/account/AccountPage";
import ListPage from "./pages/tickets/ListPage";
import LoginPage from "./pages/account/LoginPage";
import ForgotPasswordPage from "./pages/account/ForgotPasswordPage";
import ResetPasswordPage from "./pages/account/ResetPasswordPage";
import { MeetingBook } from "./pages/meetings/MeetingBook";
import MeetingsPage from "./pages/meetings/MeetingsPage";
import NotificationsPage from "./pages/tickets/NotificationsPage";
import BillingPage from "./pages/billing/BillingPage";
import HealthPage from "./pages/admin/HealthPage";
import EmergencyPage from "./pages/maintenance/EmergencyPage";
import MaintenancePage from "./pages/maintenance/MaintenancePage";
import IntegrationsPage from "./pages/admin/IntegrationsPage";
import AiConnectorPage from "./pages/ai-connector/AiConnectorPage";
import AiConnectPage from "./pages/ai-connector/AiConnectPage";
import GroupReportPage from "./pages/ai-connector/GroupReportPage";
import ReportsPage from "./pages/tickets/reports";
import RolesPage from "./pages/admin/RolesPage";
import UsersPage from "./pages/admin/UsersPage";
import AuditTrailPage from "./pages/admin/AuditTrailPage";
import { LazyMotion, MotionConfig } from "motion/react";
import "./index.css";
import { startHubPageSpeed } from "./lib/hub-page-speed";
import { OutsideLayoutVersionBar, VersionWatch } from "./components/VersionBar";
import { watchForNewVersion } from "./lib/use-new-version";

const loadMotionFeatures = () => import("./lib/motion-features").then((module) => module.default);

// Before the app is drawn, so the first page is timed too.
if (import.meta.env.PROD) startHubPageSpeed();
if (import.meta.env.PROD) watchForNewVersion();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LazyMotion features={loadMotionFeatures} strict>
    <MotionConfig reducedMotion="user">
    <BrowserRouter>
      <OutsideLayoutVersionBar />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        {/* The AI Connector's "Allow?" screen, outside the portal layout. */}
        <Route path="/ai-connect" element={<AiConnectPage />} />
        {/* A guest of a booking link made here: no sign-in. */}
        <Route path="/book/:code" element={<MeetingBook />} />
        {/* Opens a closed system when nobody can sign in. */}
        <Route path="/maintenance/emergency" element={<EmergencyPage />} />
        <Route element={<Layout />}>
          <Route path="/" element={<Navigate to="/tickets" replace />} />
          <Route path="/tickets" element={<ListPage />} />
          <Route path="/board" element={<BoardPage />} />
          <Route path="/queue" element={<ListPage queue />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="/tickets/:code" element={<IssuePage />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/integrations" element={<IntegrationsPage />} />
          <Route path="/health" element={<HealthPage />} />
          <Route path="/maintenance" element={<MaintenancePage />} />
          <Route path="/ai-connector" element={<AiConnectorPage />} />
          <Route path="/group-report" element={<GroupReportPage />} />
          <Route path="/accounts" element={<Navigate to="/billing?tab=accounts" replace />} />
          <Route path="/billing" element={<BillingPage />} />
          <Route path="/roles" element={<RolesPage />} />
          <Route path="/audit" element={<AuditTrailPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/meetings" element={<MeetingsPage />} />
          <Route path="*" element={<Navigate to="/tickets" replace />} />
        </Route>
      </Routes>
      <VersionWatch />
    </BrowserRouter>
    </MotionConfig>
    </LazyMotion>
  </React.StrictMode>,
);
