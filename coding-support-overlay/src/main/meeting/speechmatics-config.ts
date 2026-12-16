import type { MeetingLanguage } from '../../shared/meeting-prompt'

export function meetingSttBackend(): 'speechmatics' | 'legacy' {
  const backend = process.env.MEETING_STT_BACKEND?.trim() || 'speechmatics'
  if (backend !== 'speechmatics' && backend !== 'legacy') throw new Error('MEETING_STT_BACKEND phải là speechmatics hoặc legacy.')
  return backend
}

// Enhanced-only custom dictionary. Melia 1 (multilingual) explicitly rejects
// additional_vocab, so its config must stay free of this block.
// Curated for this user's CV (Java/Spring enterprise, Kafka, Oracle, AWS) and
// the target Java Software Engineer / Solution Engineer JDs. Keep entries
// English-only and avoid unrelated CS/interview trivia. Abbreviations include
// spoken-letter `sounds_like` variants to improve recognition in Vietnamese
// speech that code-switches into English.
interface VocabEntry {
  content: string
  sounds_like?: string[]
}

const term = (content: string, ...soundsLike: string[]): VocabEntry =>
  soundsLike.length ? { content, sounds_like: soundsLike } : { content }

const TECH_VOCAB_GROUPS: Record<string, VocabEntry[]> = {
  'Java & Spring': [
    term('Java'), term('Java Core'), term('Java 8'), term('Java 11'), term('Java 17'), term('Java 21'),
    term('OOP', 'O O P', 'oh oh pee'),
    term('JVM', 'J V M', 'jay vee em'),
    term('JDK', 'J D K', 'jay dee kay'),
    term('JRE', 'J R E', 'jay are ee'),
    term('Spring Boot'), term('Spring Core'),
    term('Spring MVC', 'Spring M V C', 'Spring em vee see'),
    term('Spring Security'), term('Hibernate'),
    term('JPA', 'J P A', 'jay pee ay'),
    term('Java Servlet'),
    term('RESTful API', 'RESTful A P I', 'restful ay pee eye'),
    term('Microservices')
  ],
  'Data Management & Integration': [
    term('Data Management'), term('Data Model'), term('Data Mapping'), term('Data Transformation'),
    term('Data Validation'), term('Data Quality'), term('Data Integration'), term('Data Migration'),
    term('Data Synchronization'), term('Data Processing'), term('Data Governance'),
    term('Master Data Management'),
    term('MDM', 'M D M', 'em dee em'),
    term('Enterprise Data Management'), term('Integration Platform'), term('Integration Pattern'),
    term('Integration Workflow'), term('Middleware'),
    term('ETL', 'E T L', 'ee tee el'),
    term('ELT', 'E L T', 'ee el tee'),
    term('API', 'A P I', 'ay pee eye'),
    term('REST API', 'REST A P I', 'rest ay pee eye'),
    term('JSON', 'J S O N', 'jay son', 'j son'),
    term('XML', 'X M L', 'ex em el'),
    term('Liquibase', 'liquid base', 'liqui base'),
    term('Database Migration')
  ],
  'Databases & Messaging': [
    term('SQL', 'S Q L', 'sequel', 'ess cue el'),
    term('PL/SQL', 'P L S Q L', 'P L sequel', 'pee el sequel'),
    term('Oracle'),
    term('PostgreSQL', 'Postgres', 'postgres Q L'),
    term('MySQL'),
    term('MS SQL', 'M S S Q L', 'M S sequel', 'Microsoft SQL'),
    term('MongoDB', 'Mongo D B', 'mongo dee bee'),
    term('DynamoDB', 'Dynamo D B', 'Dynamo DB'),
    term('Redis'), term('Kafka'),
    term('IBM MQ', 'I B M M Q', 'IBM queue', 'I B M queue'),
    term('Message Queue'), term('Event-Driven Architecture')
  ],
  'DevOps, Cloud & Observability': [
    term('Docker'),
    term('Kubernetes', 'kube net ease', 'kuber net ease'),
    term('CI/CD', 'C I C D', 'see eye see dee', 'CI CD'),
    term('Jenkins'), term('Harness'), term('GitHub Actions'), term('Terraform'),
    term('AWS', 'A W S', 'ay double-u ess'),
    term('AWS Lambda'), term('API Gateway', 'A P I Gateway', 'ay pee eye gateway'),
    term('ECS', 'E C S', 'ee see ess'),
    term('EKS', 'E K S', 'ee kay ess'),
    term('S3', 'S three', 'ess three'),
    term('Serverless'),
    term('OpenSearch', 'Open Search'), term('Elasticsearch'), term('Prometheus'), term('Grafana'),
    term('Monitoring'), term('Logging'), term('Production Support'),
    term('Root Cause Analysis'),
    term('RCA', 'R C A', 'are see ay'),
    term('Troubleshooting'),
    term('SLA', 'S L A', 'ess el ay'),
    term('CVE', 'C V E', 'see vee ee'),
    term('Vulnerability Remediation'), term('HashiCorp Vault')
  ],
  'Solution Engineering & Delivery': [
    term('Solution Design'), term('Solution Architecture'), term('System Architecture'), term('System Design'),
    term('Technical Specification'), term('Business Requirements'), term('Customer Requirements'),
    term('Proof of Concept'),
    term('POC', 'P O C', 'pee oh see'),
    term('Demo'), term('Pilot'), term('Technical Documentation'), term('Solution Diagram'),
    term('Configuration Guide'), term('Effort Estimation'), term('Pre-sales'), term('Technical Analysis'),
    term('Stakeholder'), term('Cross-team Coordination'), term('Presentation'),
    term('Data Structures'), term('Agile'), term('Scrum')
  ],
  'AI & Agentic Engineering': [
    term('AI', 'A I', 'ay eye'),
    term('AI Agent'), term('AI Coding Assistant'), term('AI Harness'),
    term('Agentic Engineering'), term('Code Review')
  ],
  'Languages & Testing': [
    term('JavaScript'), term('TypeScript'), term('Python'),
    term('Git'),
    term('JIRA', 'J I R A', 'jee ra'),
    term('Confluence'), term('Postman'),
    term('JUnit', 'J Unit', 'jay unit'),
    term('TestNG', 'Test N G', 'test en gee'),
    term('Selenium'), term('Cypress'),
    term('Unit Testing'), term('Integration Testing')
  ],
  'Enterprise Domains': [
    term('Healthcare'), term('MedTech'), term('Real Estate'), term('Facility Management'),
    term('ERP', 'E R P', 'ee are pee'),
    term('PLM', 'P L M', 'pee el em'),
    term('BIM', 'B I M', 'bee eye em')
  ]
}

const CORE_GROUPS = new Set([
  'Java & Spring',
  'Data Management & Integration',
  'Databases & Messaging',
  'DevOps, Cloud & Observability'
])

function flattenVocab(groups: Record<string, VocabEntry[]>): VocabEntry[] {
  const byKey = new Map<string, VocabEntry>()
  for (const entries of Object.values(groups)) {
    for (const entry of entries) {
      const content = entry.content.trim()
      if (!content) continue
      const key = content.toLowerCase()
      const existing = byKey.get(key)
      if (!existing) {
        const likes = entry.sounds_like?.map(item => item.trim()).filter(Boolean)
        byKey.set(key, { content, ...(likes?.length ? { sounds_like: [...new Set(likes)].slice(0, 5) } : {}) })
      } else if (entry.sounds_like?.length) {
        const merged = [...new Set([...(existing.sounds_like ?? []), ...entry.sounds_like.map(item => item.trim()).filter(Boolean)])]
        if (merged.length) existing.sounds_like = merged.slice(0, 5)
      }
    }
  }
  return [...byKey.values()]
}

const BUILTIN_TECH_VOCAB = flattenVocab(TECH_VOCAB_GROUPS)
const DEFAULT_TECH_VOCAB = ['TypeScript', 'JavaScript', 'React', 'Node.js', 'PostgreSQL', 'Redis',
  'Docker', 'Kubernetes', 'GraphQL', 'REST API', 'CI/CD', 'AWS', 'GitHub'].map(content => term(content))
const CORE_TECH_VOCAB = flattenVocab(Object.fromEntries(
  Object.entries(TECH_VOCAB_GROUPS).filter(([name]) => CORE_GROUPS.has(name))
))

function extraVocabulary(): VocabEntry[] {
  const raw = process.env.SPEECHMATICS_ADDITIONAL_VOCAB?.trim()
  if (!raw) return []
  const seen = new Set<string>()
  const result: VocabEntry[] = []
  for (const part of raw.split(/[\n;,]+/)) {
    const [content, ...likes] = part.split('|').map(value => value.trim()).filter(Boolean)
    if (!content || content.length > 100 || seen.has(content.toLowerCase())) continue
    seen.add(content.toLowerCase())
    result.push({ content, ...(likes.length ? { sounds_like: likes.slice(0, 5) } : {}) })
  }
  return result.slice(0, 200)
}

function itVocabulary(): VocabEntry[] {
  // full = curated CV + JD vocabulary; core = Java/Data/DB/DevOps subset for
  // faster first-session initialization. The provider caches identical lists.
  const profile = process.env.SPEECHMATICS_VOCAB_PROFILE?.trim()
  const source = profile === 'full' ? BUILTIN_TECH_VOCAB : profile === 'core' ? CORE_TECH_VOCAB : DEFAULT_TECH_VOCAB
  // Speechmatics recommends staying at/under 1,000 custom entries. Dedupe
  // account-specific terms against the built-in dictionary as well.
  const seen = new Set(source.map((entry) => entry.content.toLowerCase()))
  const extra = extraVocabulary().filter((item) => !seen.has(item.content.toLowerCase()))
  return [...source.map(entry => ({ ...entry })), ...extra].slice(0, 1000)
}

export function speechmaticsConfig(language: MeetingLanguage) {
  const model = process.env.SPEECHMATICS_MODEL?.trim() || 'enhanced'
  if (!['melia-1', 'enhanced'].includes(model)) throw new Error('SPEECHMATICS_MODEL phải là melia-1 hoặc enhanced.')
  if (model === 'enhanced' && language === 'auto') {
    throw new Error('Speechmatics Enhanced cần chọn Tiếng Việt hoặc English. Chọn Melia 1 để nhận Việt–Anh tự động.')
  }
  return {
    message: 'StartRecognition',
    audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 },
    transcription_config: model === 'melia-1'
      // Melia 1 rejects the custom dictionary; use its multilingual model as-is.
      ? { model, language: 'multi', language_hints: ['vi', 'en'], enable_partials: true }
      : { model, language, enable_partials: true, max_delay: 1.5,
          conversation_config: { end_of_utterance_silence_trigger: 1.4 },
          additional_vocab: itVocabulary() }
  }
}

export function speechmaticsCredentials() {
  const key = process.env.SPEECHMATICS_API_KEY?.trim()
  if (!key) throw new Error('Thiếu SPEECHMATICS_API_KEY. Thêm key vào .env rồi khởi động lại app. Audio sẽ được gửi tới Speechmatics.')
  const region = process.env.SPEECHMATICS_REGION?.trim() || 'global'
  if (!['global', 'eu', 'us', 'au'].includes(region)) throw new Error('SPEECHMATICS_REGION phải là global, eu, us hoặc au.')
  return { key, url: `wss://${region}.rt.speechmatics.com/v2` }
}
