import { XMLParser } from 'fast-xml-parser';
import mammoth from 'mammoth';
import type { MetadataField, SupportedFileType } from '../../src/types.ts';
import { readZipEntryTextSafe, safeLoadZip } from '../security/fileValidation.ts';
import { cleanValueString, dedupeFields, formatDateValue } from './metadataCatalog.ts';

function createSafeXmlParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    processEntities: false,
    parseTagValue: false,
    trimValues: true,
  });
}

function readXmlText(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string' || typeof val === 'number') return cleanValueString(val);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('#text' in obj) return cleanValueString(obj['#text']);
  }
  return null;
}

function collectAuthorsFromXml(xmlText: string, attrName: string): string[] {
  const regex = new RegExp(`${attrName}="([^"]{1,120})"`, 'g');
  const authors = new Set<string>();
  let match: RegExpExecArray | null = null;
  while ((match = regex.exec(xmlText)) !== null) {
    const cleaned = match[1].trim();
    if (cleaned) authors.add(cleaned);
    if (authors.size >= 15) break;
  }
  return Array.from(authors);
}

export async function analyzeOfficeDocument(
  buffer: Buffer,
  fileType: Extract<SupportedFileType, 'DOCX' | 'PPTX' | 'XLSX'>
): Promise<{ fields: MetadataField[]; warnings: string[] }> {
  const fields: MetadataField[] = [];
  const warnings: string[] = [];

  const zip = await safeLoadZip(buffer);
  const parser = createSafeXmlParser();

  const push = (field: MetadataField) => {
    if (!field.value || !field.value.trim()) return;
    fields.push(field);
  };

  // --- 1. docProps/core.xml ---
  const coreXml = await readZipEntryTextSafe(zip, 'docProps/core.xml');
  if (coreXml) {
    try {
      const parsed = parser.parse(coreXml);
      const core = parsed?.['cp:coreProperties'] ?? parsed?.coreProperties ?? {};

      const creator = readXmlText(core['dc:creator']);
      if (creator) {
        push({
          id: 'office.creator',
          key: 'dc:creator',
          label: 'Author',
          value: creator,
          group: 'Personal Information',
          explanation: 'Author name stored inside the document core properties.',
          privacyRelevance: 'Medium — directly identifies who created the document.',
          sensitivity: 'medium',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const lastModifiedBy = readXmlText(core['cp:lastModifiedBy']);
      if (lastModifiedBy) {
        push({
          id: 'office.lastModifiedBy',
          key: 'cp:lastModifiedBy',
          label: 'Last Modified By',
          value: lastModifiedBy,
          group: 'Personal Information',
          explanation: 'Name of the user who last saved this document.',
          privacyRelevance: 'Medium — exposes editors or reviewers beyond the original author.',
          sensitivity: 'medium',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const title = readXmlText(core['dc:title']);
      if (title) {
        push({
          id: 'office.title',
          key: 'dc:title',
          label: 'Document Title',
          value: title,
          group: 'Document Information',
          explanation: 'Embedded document title stored in core properties.',
          privacyRelevance: 'Low — may reflect internal names or draft subjects.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const subject = readXmlText(core['dc:subject']);
      if (subject) {
        push({
          id: 'office.subject',
          key: 'dc:subject',
          label: 'Subject',
          value: subject,
          group: 'Document Information',
          explanation: 'Document subject metadata.',
          privacyRelevance: 'Low — may reveal context or internal topic notes.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const description = readXmlText(core['dc:description']);
      if (description) {
        push({
          id: 'office.description',
          key: 'dc:description',
          label: 'Description / Comments',
          value: description,
          group: 'Document Information',
          explanation: 'Summary comments stored in the document properties.',
          privacyRelevance: 'Low — review for private notes before sharing.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const keywords = readXmlText(core['cp:keywords']);
      if (keywords) {
        push({
          id: 'office.keywords',
          key: 'cp:keywords',
          label: 'Keywords',
          value: keywords,
          group: 'Document Information',
          explanation: 'Tags or keywords stored in document properties.',
          privacyRelevance: 'Low — reflects categorization metadata.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const category = readXmlText(core['cp:category']);
      if (category) {
        push({
          id: 'office.category',
          key: 'cp:category',
          label: 'Category',
          value: category,
          group: 'Document Information',
          explanation: 'Category property saved with the document.',
          privacyRelevance: 'Low — internal organization tag.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const created = formatDateValue(readXmlText(core['dcterms:created']));
      if (created) {
        push({
          id: 'office.created',
          key: 'dcterms:created',
          label: 'Creation Date',
          value: created,
          group: 'Document Information',
          explanation: 'Timestamp when the document was originally created.',
          privacyRelevance: 'Medium — reveals document age and creation timeline.',
          sensitivity: 'medium',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const modified = formatDateValue(readXmlText(core['dcterms:modified']));
      if (modified) {
        push({
          id: 'office.modified',
          key: 'dcterms:modified',
          label: 'Last Modified Date',
          value: modified,
          group: 'Document Information',
          explanation: 'Timestamp of the last recorded save.',
          privacyRelevance: 'Low — shows when the file was last edited.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const lastPrinted = formatDateValue(readXmlText(core['cp:lastPrinted']));
      if (lastPrinted) {
        push({
          id: 'office.lastPrinted',
          key: 'cp:lastPrinted',
          label: 'Last Printed Date',
          value: lastPrinted,
          group: 'Document Information',
          explanation: 'Timestamp showing when the file was last sent to a printer.',
          privacyRelevance: 'Low — reveals physical printing activity.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }

      const revision = readXmlText(core['cp:revision']);
      if (revision) {
        push({
          id: 'office.revision',
          key: 'cp:revision',
          label: 'Revision Number',
          value: revision,
          group: 'Document Information',
          explanation: 'Count of times the document has been saved or revised.',
          privacyRelevance: 'Low — hints at editing iterations.',
          sensitivity: 'low',
          source: 'docProps/core.xml',
          removable: true,
        });
      }
    } catch {
      warnings.push('Could not parse docProps/core.xml cleanly.');
    }
  }

  // --- 2. docProps/app.xml ---
  const appXml = await readZipEntryTextSafe(zip, 'docProps/app.xml');
  if (appXml) {
    try {
      const parsed = parser.parse(appXml);
      const props = parsed?.Properties ?? {};

      const application = readXmlText(props.Application);
      if (application) {
        push({
          id: 'office.application',
          key: 'Application',
          label: 'Application Used',
          value: application,
          group: 'Document Information',
          explanation: 'Office application name that created or last saved the file.',
          privacyRelevance: 'Low — discloses software suite used.',
          sensitivity: 'low',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const appVersion = readXmlText(props.AppVersion);
      if (appVersion) {
        push({
          id: 'office.appVersion',
          key: 'AppVersion',
          label: 'Application Version',
          value: appVersion,
          group: 'Technical Information',
          explanation: 'Version number of the software used to save the file.',
          privacyRelevance: 'Low — indicates software version.',
          sensitivity: 'low',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const company = readXmlText(props.Company);
      if (company) {
        push({
          id: 'office.company',
          key: 'Company',
          label: 'Company / Organization',
          value: company,
          group: 'Personal Information',
          explanation: 'Organization name recorded in extended document properties.',
          privacyRelevance: 'Medium — reveals employer or affiliated organization.',
          sensitivity: 'medium',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const manager = readXmlText(props.Manager);
      if (manager) {
        push({
          id: 'office.manager',
          key: 'Manager',
          label: 'Manager',
          value: manager,
          group: 'Personal Information',
          explanation: 'Manager name recorded in extended document properties.',
          privacyRelevance: 'Medium — reveals internal reporting relationships or names.',
          sensitivity: 'medium',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const template = readXmlText(props.Template);
      if (template) {
        push({
          id: 'office.template',
          key: 'Template',
          label: 'Document Template',
          value: template,
          group: 'Document Information',
          explanation: 'Template name or path used to initialize the document.',
          privacyRelevance: 'Low — may hint at internal organizational templates.',
          sensitivity: 'low',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const totalTime = readXmlText(props.TotalTime);
      if (totalTime && totalTime !== '0') {
        push({
          id: 'office.totalTime',
          key: 'TotalTime',
          label: 'Total Editing Time',
          value: `${totalTime} min`,
          group: 'Document Information',
          explanation: 'Total minutes spent editing recorded by the office suite.',
          privacyRelevance: 'Low — reveals effort or draft editing duration.',
          sensitivity: 'low',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const pages = readXmlText(props.Pages);
      if (pages) {
        push({
          id: 'office.pages',
          key: 'Pages',
          label: 'Reported Pages',
          value: pages,
          group: 'Technical Information',
          explanation: 'Page count recorded in application metadata.',
          privacyRelevance: 'Low — general document metric.',
          sensitivity: 'low',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const slides = readXmlText(props.Slides);
      if (slides) {
        push({
          id: 'office.slides',
          key: 'Slides',
          label: 'Reported Slides',
          value: slides,
          group: 'Technical Information',
          explanation: 'Slide count recorded in presentation metadata.',
          privacyRelevance: 'Low — general presentation metric.',
          sensitivity: 'low',
          source: 'docProps/app.xml',
          removable: true,
        });
      }

      const words = readXmlText(props.Words);
      if (words) {
        push({
          id: 'office.words',
          key: 'Words',
          label: 'Reported Word Count',
          value: words,
          group: 'Technical Information',
          explanation: 'Word count cached inside application metadata.',
          privacyRelevance: 'Low — general document metric.',
          sensitivity: 'low',
          source: 'docProps/app.xml',
          removable: true,
        });
      }
    } catch {
      warnings.push('Could not parse docProps/app.xml cleanly.');
    }
  }

  // --- 3. docProps/custom.xml ---
  const customXml = await readZipEntryTextSafe(zip, 'docProps/custom.xml');
  if (customXml) {
    try {
      const parsed = parser.parse(customXml);
      const rawProps = parsed?.Properties?.property;
      const propList = Array.isArray(rawProps) ? rawProps : rawProps ? [rawProps] : [];
      if (propList.length > 0) {
        const names = propList
          .slice(0, 8)
          .map((p) => cleanValueString((p as Record<string, unknown>)?.['@_name']))
          .filter((v): v is string => Boolean(v));
        push({
          id: 'office.customProperties',
          key: 'CustomProperties',
          label: 'Custom Properties',
          value: `${propList.length} field${propList.length === 1 ? '' : 's'}${names.length ? ` (${names.join(', ')})` : ''}`,
          group: 'Document Information',
          explanation: 'User-defined custom metadata stored inside docProps/custom.xml.',
          privacyRelevance: 'Medium — custom properties often hold internal IDs, client names, or labels.',
          sensitivity: 'medium',
          source: 'docProps/custom.xml',
          removable: true,
        });
      }
    } catch {
      warnings.push('Custom properties file was detected but could not be parsed.');
    }
  }

  // --- 4. Format-specific inspections ---
  if (fileType === 'DOCX') {
    const commentsXml = await readZipEntryTextSafe(zip, 'word/comments.xml');
    if (commentsXml) {
      const authors = collectAuthorsFromXml(commentsXml, 'w:author');
      const commentMatches = commentsXml.match(/<w:comment\b/g);
      const count = commentMatches?.length ?? 0;
      if (count > 0 || authors.length > 0) {
        push({
          id: 'docx.comments',
          key: 'Comments',
          label: 'Review Comments',
          value: `${count} comment${count === 1 ? '' : 's'}${authors.length ? ` by ${authors.join(', ')}` : ''}`,
          group: 'Personal Information',
          explanation: 'Embedded margin comments left during document review.',
          privacyRelevance: 'High — comments frequently reveal reviewer names and internal discussions.',
          sensitivity: 'high',
          source: 'word/comments.xml',
          removable: true,
        });
      }
    }

    const docXml = await readZipEntryTextSafe(zip, 'word/document.xml', 8 * 1024 * 1024);
    if (docXml) {
      const hasTrackChanges = /<w:(ins|del)\b/.test(docXml);
      if (hasTrackChanges) {
        const revAuthors = collectAuthorsFromXml(docXml, 'w:author');
        push({
          id: 'docx.revisions',
          key: 'TrackedRevisions',
          label: 'Tracked Revisions',
          value: revAuthors.length
            ? `Present (authors: ${revAuthors.join(', ')})`
            : 'Tracked insertions/deletions detected',
          group: 'Personal Information',
          explanation: 'Revision history entries embedded inside the document XML.',
          privacyRelevance: 'High — may contain deleted text and reviewer identities.',
          sensitivity: 'high',
          source: 'word/document.xml',
          removable: false,
          removalNote: 'Accept or reject tracked changes inside Word/LibreOffice to remove revision history safely without altering text.',
        });
      }
    }

    // Use mammoth solely for verifying document structure/text metrics safely
    try {
      const textResult = await mammoth.extractRawText({ buffer });
      const wordCount = textResult.value.trim()
        ? textResult.value.trim().split(/\s+/).length
        : 0;
      push({
        id: 'docx.extractedWordCount',
        key: 'DetectedWords',
        label: 'Detected Text Words',
        value: String(wordCount),
        group: 'Technical Information',
        explanation: 'Word count verified from the document body via Mammoth.',
        privacyRelevance: 'Low — structural content statistic only.',
        sensitivity: 'low',
        source: 'Mammoth Text Check',
        removable: false,
        removalNote: 'Derived from document body content.',
      });
    } catch {
      warnings.push('Mammoth text check could not read the document body.');
    }
  } else if (fileType === 'PPTX') {
    const slideFiles = Object.keys(zip.files).filter((name) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(name)
    );
    push({
      id: 'pptx.slideCount',
      key: 'SlideCount',
      label: 'Slide Count',
      value: `${slideFiles.length} slide${slideFiles.length === 1 ? '' : 's'}`,
      group: 'Technical Information',
      explanation: 'Number of slide XML parts inside the presentation package.',
      privacyRelevance: 'Low — structural presentation metric.',
      sensitivity: 'low',
      source: 'OOXML Package',
      removable: false,
      removalNote: 'Structural property of the presentation.',
    });

    const notesFiles = Object.keys(zip.files).filter((name) =>
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name)
    );
    if (notesFiles.length > 0) {
      push({
        id: 'pptx.notes',
        key: 'SpeakerNotes',
        label: 'Speaker Notes',
        value: `${notesFiles.length} notes slide${notesFiles.length === 1 ? '' : 's'} detected`,
        group: 'Document Information',
        explanation: 'Hidden presenter notes stored inside the presentation archive.',
        privacyRelevance: 'Medium — speaker notes often contain internal talking points.',
        sensitivity: 'medium',
        source: 'ppt/notesSlides/',
        removable: false,
        removalNote: 'Review and remove speaker notes manually inside PowerPoint/Impress so content intent is preserved.',
      });
    }

    const commentAuthorsXml = await readZipEntryTextSafe(zip, 'ppt/commentAuthors.xml');
    if (commentAuthorsXml) {
      const authors = collectAuthorsFromXml(commentAuthorsXml, 'name');
      if (authors.length > 0) {
        push({
          id: 'pptx.commentAuthors',
          key: 'CommentAuthors',
          label: 'Comment Authors',
          value: authors.join(', '),
          group: 'Personal Information',
          explanation: 'Reviewer names listed in presentation comments.',
          privacyRelevance: 'High — exposes reviewer identities.',
          sensitivity: 'high',
          source: 'ppt/commentAuthors.xml',
          removable: true,
        });
      }
    }
  } else if (fileType === 'XLSX') {
    const workbookXml = await readZipEntryTextSafe(zip, 'xl/workbook.xml');
    if (workbookXml) {
      try {
        const parsed = parser.parse(workbookXml);
        const sheetsNode = parsed?.workbook?.sheets?.sheet;
        const sheets = Array.isArray(sheetsNode)
          ? sheetsNode
          : sheetsNode
            ? [sheetsNode]
            : [];
        if (sheets.length > 0) {
          push({
            id: 'xlsx.sheetCount',
            key: 'SheetCount',
            label: 'Worksheet Count',
            value: `${sheets.length} sheet${sheets.length === 1 ? '' : 's'}`,
            group: 'Technical Information',
            explanation: 'Total number of worksheets inside the workbook.',
            privacyRelevance: 'Low — structural spreadsheet property.',
            sensitivity: 'low',
            source: 'xl/workbook.xml',
            removable: false,
            removalNote: 'Structural property of the workbook.',
          });

          const hiddenSheets = sheets
            .filter((s) => {
              const state = (s as Record<string, unknown>)?.['@_state'];
              return state === 'hidden' || state === 'veryHidden';
            })
            .map((s) => cleanValueString((s as Record<string, unknown>)?.['@_name']))
            .filter((n): n is string => Boolean(n));

          if (hiddenSheets.length > 0) {
            push({
              id: 'xlsx.hiddenSheets',
              key: 'HiddenSheets',
              label: 'Hidden Worksheets',
              value: hiddenSheets.join(', '),
              group: 'Document Information',
              explanation: 'Worksheets marked hidden or veryHidden inside the workbook.',
              privacyRelevance: 'High — hidden sheets may hold source data, names, or financial drafts.',
              sensitivity: 'high',
              source: 'xl/workbook.xml',
              removable: false,
              removalNote: 'Inspect and delete hidden sheets manually inside Excel/Calc before sharing.',
            });
          }
        }
      } catch {
        warnings.push('Could not parse xl/workbook.xml cleanly.');
      }
    }

    const commentFiles = Object.keys(zip.files).filter((name) =>
      /^xl\/(comments|threadedComments\/threadedComment)\d*\.xml$/.test(name)
    );
    if (commentFiles.length > 0) {
      push({
        id: 'xlsx.comments',
        key: 'WorkbookComments',
        label: 'Cell Comments',
        value: `${commentFiles.length} comment file${commentFiles.length === 1 ? '' : 's'} detected`,
        group: 'Personal Information',
        explanation: 'Notes or threaded comments attached to spreadsheet cells.',
        privacyRelevance: 'Medium — may reveal reviewer names and internal notes.',
        sensitivity: 'medium',
        source: 'xl/comments*.xml',
        removable: true,
      });
    }

    const externalLinks = Object.keys(zip.files).filter((name) =>
      name.startsWith('xl/externalLinks/')
    );
    if (externalLinks.length > 0) {
      push({
        id: 'xlsx.externalLinks',
        key: 'ExternalLinks',
        label: 'External Data Links',
        value: `${externalLinks.length} external link reference${externalLinks.length === 1 ? '' : 's'}`,
        group: 'Document Information',
        explanation: 'References to external workbooks or file paths.',
        privacyRelevance: 'Medium — external links can disclose local usernames or network folder paths.',
        sensitivity: 'medium',
        source: 'xl/externalLinks/',
        removable: false,
        removalNote: 'Break external links inside Excel/Calc to avoid breaking formulas automatically.',
      });
    }
  }

  return {
    fields: dedupeFields(fields),
    warnings,
  };
}
