import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createClinicClient } from './data/supabase';
import { LocaleProvider } from './locale';
import './styles.css';

const client = createClinicClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
createRoot(document.getElementById('root')!).render(<LocaleProvider><App client={client} /></LocaleProvider>);
