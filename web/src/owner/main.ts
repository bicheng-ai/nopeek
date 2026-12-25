import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import '../fonts/fonts.css';
import '../base.css';
import { startLang } from '../i18n.ts';
import { startOwner } from './index.ts';

document.documentElement.classList.add('ready');
startLang('owner');
startOwner();
