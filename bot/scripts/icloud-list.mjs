import { discoverIcloudCalendars } from '../src/icloud-caldav.mjs';

const { ICLOUD_USERNAME, ICLOUD_APP_PASSWORD } = process.env;
try {
  if (!ICLOUD_USERNAME || !ICLOUD_APP_PASSWORD) {
    throw new Error('Укажи ICLOUD_USERNAME и пароль приложения в ICLOUD_APP_PASSWORD.');
  }
  const calendars = await discoverIcloudCalendars(ICLOUD_USERNAME, ICLOUD_APP_PASSWORD);
  console.log(calendars.length
    ? calendars.map(({ label, url }) => label.replace(/[\r\n\t]+/g, ' ') + '\t' + url).join('\n')
    : 'Не найдено доступных для редактирования календарей iCloud.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
