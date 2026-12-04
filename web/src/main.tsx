import '@mantine/core/styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider, Container, Title, Text } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const queryClient = new QueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider>
      <QueryClientProvider client={queryClient}>
        <Container py="xl">
          <Title>Fena Shop</Title>
          <Text c="dimmed">Orders module: scaffold is running.</Text>
        </Container>
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
