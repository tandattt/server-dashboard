import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { FeedbackProvider } from './components/Feedback';
import { UploadProvider } from './components/UploadManager';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FeedbackProvider>
      <UploadProvider>
        <App />
      </UploadProvider>
    </FeedbackProvider>
  </StrictMode>
);
