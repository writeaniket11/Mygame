import { Suspense } from 'react';
import AdminLogin from '@/components/admin/AdminLogin';

export const metadata = { title: 'Admin sign in · LuckySpin' };
export default function Page() {
  return <div className="auth-wrap"><Suspense><AdminLogin /></Suspense></div>;
}
