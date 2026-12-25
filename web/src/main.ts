import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import './fonts/fonts.css';
import './base.css';
import { startCheck } from './check/index.ts';
import { startEyes } from './eyes/index.ts';
import { startHero } from './hero/index.ts';
import { startLang } from './i18n.ts';
import { startRest } from './rest/index.ts';
import { startSteal } from './steal/index.ts';

document.documentElement.classList.add('ready');
startLang();
startSteal();
startEyes();
startCheck();
startRest();
startHero();
