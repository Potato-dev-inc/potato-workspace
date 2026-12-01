// The two ready-made crews that come with the app have names in the app's language. Any other crew keeps the name it has.
import { getLanguage, t } from '../i18n';
import { en, type MessageKey } from '../i18n/en';

/** A role of a ready-made crew, named in the app's language; any other role keeps its name. */
export function roleName(slug: string, name: string): string {
  const key = `r24.role.${name.trim().toLowerCase()}`;
  return getLanguage() !== 'en' && slug.startsWith('starter:') && key in en ? t(key as MessageKey) : name;
}

/** A ready-made crew's task in the app's language; the {folder} stays, the crew fills it in when it starts. Any other task is kept. */
export function starterTask(slug: string, role: string, task: string): string {
  const key = `r24.pal.task.${role.trim().toLowerCase()}`;
  return getLanguage() !== 'en' && slug.startsWith('starter:') && key in en ? t(key as MessageKey) : task;
}

export function crewName(crew: { slug: string; name: string }): string {
  if (crew.slug === 'template:our-way') return t('r15.crew.ourWay');
  if (crew.slug === 'template:how-we-work') return t('r15.crew.howWeWork');
  if (crew.slug === 'starter:builder-reviewer') return t('r23ui.crew.builderReviewer');
  if (crew.slug === 'starter:fix-the-tests') return t('r23ui.crew.fixTheTests');
  if (crew.slug === 'starter:research-write') return t('r23ui.crew.researchWrite');
  return crew.name;
}
