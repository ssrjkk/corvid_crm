-- CONVERTED без ссылок — след старого `leads.setStatus`, который принимал
-- любой статус. Такая заявка не конвертируется (статус терминален) и не
-- возвращается в работу через UI. После этой миграции инвариант «CONVERTED ⇒
-- contactId ИЛИ dealId» держат серверные процедуры, а не надежда на UI.
--
-- Удаление контакта/сделки обнуляет только одну ссылку (onDelete: SetNull),
-- поэтому «обе пусты» — это именно след ручной установки статуса, а не
-- последствие удаления связанной записи.
UPDATE "Lead"
SET "status" = 'NEW', "updatedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'CONVERTED' AND "contactId" IS NULL AND "dealId" IS NULL;
