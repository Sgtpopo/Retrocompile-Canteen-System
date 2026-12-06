import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { homeFor, useAuth } from './auth';
import Login from './pages/Login';
import { StudentLayout, StaffLayout } from './components/Layouts';
import Home from './pages/student/Home';
import Stall from './pages/student/Stall';
import Orders from './pages/student/Orders';
import OrderDetail from './pages/student/OrderDetail';
import Alerts from './pages/student/Alerts';
import Queue from './pages/vendor/Queue';
import MenuStock from './pages/vendor/MenuStock';
import Health from './pages/admin/Health';
import Reports from './pages/admin/Reports';
import Users from './pages/admin/Users';
import { CartProvider } from './cart';

function RequireRole({ role }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== role) return <Navigate to={homeFor(user.role)} replace />;
  return <Outlet />;
}

export default function App() {
  const { user } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to={homeFor(user.role)} replace /> : <Login />} />

      <Route element={<RequireRole role="student" />}>
        <Route element={<CartProvider><StudentLayout /></CartProvider>}>
          <Route path="/" element={<Home />} />
          <Route path="/stalls/:id" element={<Stall />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/:id" element={<OrderDetail />} />
          <Route path="/alerts" element={<Alerts />} />
        </Route>
      </Route>

      <Route element={<RequireRole role="vendor" />}>
        <Route element={<StaffLayout kind="vendor" links={[['/vendor/queue', 'Live queue'], ['/vendor/menu', 'Menu & stock']]} />}>
          <Route path="/vendor/queue" element={<Queue />} />
          <Route path="/vendor/menu" element={<MenuStock />} />
        </Route>
      </Route>

      <Route element={<RequireRole role="admin" />}>
        <Route element={<StaffLayout kind="admin" links={[['/admin/health', 'System health'], ['/admin/reports', 'Reports'], ['/admin/users', 'Users']]} />}>
          <Route path="/admin/health" element={<Health />} />
          <Route path="/admin/reports" element={<Reports />} />
          <Route path="/admin/users" element={<Users />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to={user ? homeFor(user.role) : '/login'} replace />} />
    </Routes>
  );
}
