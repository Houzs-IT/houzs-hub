-- Meeting files kept the type the uploader's browser sent (e.g. text/html), and the Meetings pages in the hub
-- and in each ERP opened a file as a blob with that type, which runs as a page on that site. Uploads now store
-- the type read from the bytes (services/meetings/meeting-files.ts); older rows that are not an image or a PDF
-- become a plain download.
-- RE-RUN: safe.
-- REVERSAL: none needed; the original types were never trusted.
UPDATE meeting_files
SET mime_type = 'application/octet-stream'
WHERE lower(trim(split_part(mime_type, ';', 1))) NOT IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'application/octet-stream');
