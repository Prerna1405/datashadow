# DataShadow

**Your files may reveal more about you than you think.**

DataShadow is a local-first privacy analysis tool that inspects uploaded images, PDFs, and Office documents to reveal embedded metadata, explain why it matters, generate clean PDF privacy reports, and create cleaned copies without modifying your original files.

## Features

- **Real metadata extraction** for `JPG`, `JPEG`, `PNG`, `TIFF`, `PDF`, `DOCX`, `PPTX`, and `XLSX`
  - **Images**: Camera make/model, lens, owner/serial number, capture and modified dates, GPS coordinates, software, dimensions, orientation, color profile, and PNG text/time chunks.
  - **PDFs**: Info dictionary (`Author`, `Title`, `Subject`, `Creator`, `Producer`, `Keywords`, dates), XMP metadata packets, and embedded attachment detection.
  - **Office documents**: `docProps/core.xml`, `docProps/app.xml`, `docProps/custom.xml`, DOCX review comments and tracked revision authors, PPTX speaker notes and comment authors, XLSX hidden sheets, comments, and external links.
- **Heuristic privacy risk assessment** (`Low`, `Medium`, `High`) based on the sensitivity of detected metadata fields, paired with plain-English explanations and a clear heuristic disclaimer.
- **Metadata removal & verification**: Remove all supported removable metadata or choose individual fields. Every cleaned file is automatically re-scanned to show exactly what was removed and what remains. Original files are never modified.
- **PDF Privacy Reports**: Export clean, multi-page privacy reports containing file details, risk assessment, grouped metadata tables, and cleaning diffs.
- **Scan History & Settings**: Optional SQLite-backed history (original uploaded files are never stored), configurable upload size limit, automatic temp file cleanup, and one-click history/temp clearing.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Framer Motion, Lucide React, React Router
- **Backend**: Node.js, Express, TypeScript
- **Database**: SQLite with Prisma ORM
- **Analysis & Cleaning**: `exifr`, `sharp`, `pdf-lib`, `jszip`, `mammoth`, `fast-xml-parser`
- **Security**: Magic-byte + structural OOXML validation, zip-bomb entry/size limits, XXE-safe XML parsing, path confinement, filename sanitization, rate limiting, and TTL-based temp file cleanup.

No paid APIs, external AI services, or cloud subscriptions are required.

## Installation & Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure environment variables:
   ```bash
   cp .env.example .env
   ```

3. Generate Prisma client and sync the SQLite database:
   ```bash
   npm run db:generate
   npm run db:push
   ```

4. Start the development server:
   ```bash
   npm run dev
   ```

The application serves both the API and frontend on `http://localhost:3000`.

## Environment Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | `file:./dev.db` | Local SQLite database path |
| `PORT` | `3000` | HTTP server port |
| `MAX_UPLOAD_CEILING_MB` | `50` | Maximum server-side upload ceiling |
| `TEMP_FILE_TTL_MINUTES` | `10` | Automatic expiration window for temporary working files |

## Security Notes

- Files are validated by binary content signatures (and internal XML structure for DOCX/PPTX/XLSX), not file extensions alone.
- Executable and script files are rejected immediately.
- Temporary uploads and downloads are stored with random UUID filenames inside a confined `.tmp/datashadow/` directory, checked against path traversal, and purged automatically.
- Extracted metadata values are never written to server logs.
- XML parsers disable external entity processing.

## Testing

To verify compilation and types:
```bash
npm run lint
npm run build
```

Test scanning and cleaning with real files across formats:
- A photo (`JPG`/`JPEG`) with EXIF camera/GPS metadata — verify GPS triggers `High risk` and removing GPS drops risk appropriately.
- A `PNG` with `tEXt`/`tIME` chunks — verify lossless chunk stripping.
- A `PDF` with `Author`, `Creator`, `Producer`, and XMP — verify Info + XMP removal and re-scan diff.
- A `DOCX`, `PPTX`, or `XLSX` with `core.xml`/`app.xml` properties and comments — verify removal and intact document readability.
- A mismatched file (e.g., text file renamed to `.pdf`) — verify rejection by magic-byte validation.
