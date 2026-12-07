import '@mantine/core/styles.css';
import { createTheme, MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { queryClient } from './api/queries';
import { AppLayout } from './components/AppLayout';
import { IdentifyPage } from './pages/IdentifyPage';
import { ShopPage } from './pages/ShopPage';
import { SessionProvider } from './session/session';

const theme = createTheme({
  primaryColor: 'teal',
  defaultRadius: 'md',
});

const router = createBrowserRouter([
  { path: '/', element: <IdentifyPage /> },
  {
    // Pages for an identified customer.
    element: <AppLayout />,
    children: [
      { path: '/shop', element: <ShopPage /> },
      // Order pages load on first visit, so the shop does not wait for them.
      {
        path: '/orders',
        lazy: async () => ({ Component: (await import('./pages/OrdersPage')).OrdersPage }),
      },
      {
        path: '/orders/:orderId',
        lazy: async () => ({ Component: (await import('./pages/OrderPage')).OrderPage }),
      },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <RouterProvider router={router} />
        </SessionProvider>
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
