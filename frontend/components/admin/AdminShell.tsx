'use client';

import React, { useState } from 'react';
import { AdminSidebar } from './AdminSidebar';
import { AdminHeader } from './AdminHeader';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { canReadAdminPath } from '@/lib/auth/adminAccess';

export interface AdminShellProps {
  children: React.ReactNode;
}

export const AdminShell: React.FC<AdminShellProps> = ({ children }) => {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const pathname = usePathname() || '/admin';
  const { user } = useAuth();
  const allowed = canReadAdminPath(user?.permissions, pathname);

  return (
    <div className="min-h-screen bg-[#F6F8FC] text-[#172B4D] flex font-sans antialiased">
      {/* Navigation Sidebar */}
      <AdminSidebar
        isCollapsed={isCollapsed}
        onToggleCollapse={() => setIsCollapsed(!isCollapsed)}
        isMobileOpen={isMobileOpen}
        onCloseMobile={() => setIsMobileOpen(false)}
      />

      {/* Main Viewport */}
      <div className="flex-1 flex flex-col min-w-0 min-h-screen">
        {/* Top Header */}
        <AdminHeader
          isCollapsed={isCollapsed}
          onToggleCollapse={() => setIsCollapsed(!isCollapsed)}
          onOpenMobile={() => setIsMobileOpen(true)}
        />

        {/* Page Content Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          <div className="max-w-7xl mx-auto space-y-6">
            {allowed ? children : (
              <div role="alert" className="max-w-lg mx-auto mt-10 bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3 shadow-sm">
                <ShieldAlert className="w-10 h-10 text-amber-500 mx-auto" aria-hidden="true" />
                <h1 className="text-lg font-bold text-slate-900">You do not have access to this module</h1>
                <p className="text-sm text-slate-500">Your administrator role does not include this area. Ask a Super Admin if you need access.</p>
                <Link href="/admin/dashboard" className="inline-block px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold">Back to dashboard</Link>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
};
