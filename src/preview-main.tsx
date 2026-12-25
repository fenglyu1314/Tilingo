import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PreviewWindow } from './preview/PreviewWindow';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PreviewWindow />
  </StrictMode>,
);
