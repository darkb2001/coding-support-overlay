import type { MeetingLanguage } from '../../shared/meeting-prompt'

export function meetingSttBackend(): 'speechmatics' | 'legacy' {
  const backend = process.env.MEETING_STT_BACKEND?.trim() || 'speechmatics'
  if (backend !== 'speechmatics' && backend !== 'legacy') throw new Error('MEETING_STT_BACKEND phải là speechmatics hoặc legacy.')
  return backend
}

// Enhanced-only custom dictionary. Melia 1 (multilingual) explicitly rejects
// additional_vocab, so its config must stay free of this block.
// Keep every entry English: this list exists for Vietnamese speech that
// code-switches into English technical terms.
const TECH_VOCAB_GROUPS: Record<string, string[]> = {
  'Backend & APIs': [
    'Backend', 'Frontend', 'Full-stack', 'API', 'REST', 'RESTful API', 'REST API',
    'GraphQL', 'gRPC', 'WebSocket', 'Webhook', 'API Gateway', 'Reverse Proxy',
    'Forward Proxy', 'Load Balancer', 'Rate Limiting', 'Throttling', 'Circuit Breaker',
    'Bulkhead', 'Retry with Backoff', 'Idempotency', 'Idempotency Key', 'Pagination',
    'Cursor-based Pagination', 'Offset Pagination', 'HATEOAS', 'OpenAPI', 'Swagger',
    'JSON', 'XML', 'YAML', 'Protocol Buffers', 'Protobuf', 'Avro', 'Thrift',
    'MessagePack', 'HTTP/2', 'HTTP/3', 'CORS', 'API Versioning',
    'Backward Compatibility', 'Breaking Change', 'SDK', 'CLI', 'Cron Job',
    'Background Job', 'Worker Queue', 'Task Queue', 'Scheduler',
    'Distributed Transaction', 'Two-Phase Commit', 'Distributed Lock',
    'Leader Election', 'Service Discovery', 'API Composition', 'Backend for Frontend',
    'BFF', 'Strangler Fig', 'Sidecar', 'Service Mesh', 'Istio', 'Envoy', 'Consul',
    'Eureka', 'Config Server', 'Feature Flag', 'Graceful Shutdown', 'Health Check',
    'Readiness Probe', 'Liveness Probe', 'Graceful Degradation', 'Backpressure',
    'Flow Control', 'Long Polling', 'Short Polling', 'Server-Sent Events', 'SSE'
  ],
  'Java & JVM': [
    'Java', 'JVM', 'JRE', 'JDK', 'Java 17', 'Java 21', 'Spring', 'Spring Boot',
    'Spring Framework', 'Spring MVC', 'Spring WebFlux', 'Spring Security',
    'Spring Data', 'Spring Data JPA', 'Spring Cloud', 'Spring Batch',
    'Spring Integration', 'Spring Kafka', 'Hibernate', 'JPA',
    'Jakarta Persistence', 'JDBC', 'JTA', 'JMS', 'Maven', 'Gradle', 'JUnit',
    'JUnit 5', 'Mockito', 'AssertJ', 'Testcontainers', 'Lombok', 'MapStruct',
    'Jackson', 'Gson', 'SLF4J', 'Logback', 'Log4j', 'Micrometer', 'Actuator',
    'Tomcat', 'Jetty', 'Netty', 'Quarkus', 'Micronaut',
    'GraalVM', 'Project Loom', 'Virtual Threads',
    'Structured Concurrency', 'CompletableFuture', 'ExecutorService', 'ForkJoinPool',
    'Garbage Collection', 'G1 GC', 'ZGC', 'Shenandoah', 'JVM Tuning', 'Heap Dump',
    'Thread Dump', 'JFR', 'JProfiler', 'VisualVM', 'JMX', 'MBeans', 'Bytecode',
    'JIT Compiler', 'ClassLoader', 'Reflection', 'Annotation Processing', 'Records',
    'Sealed Classes', 'Pattern Matching', 'Optional', 'Stream API',
    'Reactive Streams', 'Project Reactor', 'RxJava', 'Kotlin',
    'Collections Framework', 'ArrayList', 'LinkedList', 'HashMap', 'TreeMap',
    'LinkedHashMap', 'ConcurrentHashMap', 'CopyOnWriteArrayList', 'HashSet',
    'Iterator', 'Comparator', 'Comparable', 'equals', 'hashCode', 'String Pool',
    'StringBuilder', 'Immutable', 'Autoboxing', 'Generics', 'Type Erasure',
    'Checked Exception', 'Unchecked Exception', 'RuntimeException',
    'try-with-resources', 'Lambda', 'Functional Interface', 'Method Reference',
    'Interface', 'Abstract Class', 'Polymorphism', 'Inheritance', 'Encapsulation',
    'Overloading', 'Overriding', 'static', 'final', 'synchronized', 'volatile',
    'Java Memory Model', 'happens-before', 'ThreadLocal', 'ReentrantLock',
    'AtomicInteger', 'CountDownLatch', 'Thread Pool', 'Bean', 'ApplicationContext',
    'Autowired', 'Transactional', 'Bean Scope', 'AOP', 'Lazy Loading',
    'Eager Loading', 'N+1 Problem', 'Entity Manager', 'Persistence Context'
  ],
  'Databases & Data': [
    'SQL', 'NoSQL', 'Relational Database', 'Document Database', 'Key-Value Store',
    'Column-Family Store', 'Graph Database', 'Time-Series Database',
    'In-Memory Database', 'OLTP', 'OLAP', 'Data Warehouse', 'Data Lake', 'Lakehouse',
    'Schema', 'Index', 'B-Tree', 'Hash Index', 'Composite Index', 'Query Planner',
    'Query Optimization', 'Execution Plan', 'Transaction', 'ACID', 'BASE',
    'Isolation Level', 'Read Committed', 'Repeatable Read', 'Serializable',
    'Dirty Read', 'Phantom Read', 'Normalization', 'Denormalization', 'Primary Key',
    'Foreign Key', 'Composite Key', 'Unique Constraint', 'Materialized View',
    'Stored Procedure', 'Trigger', 'Connection Pool', 'Database Migration',
    'Flyway', 'Liquibase', 'ORM', 'Sharding', 'Partitioning', 'Replication',
    'Read Replica', 'Primary-Replica', 'Multi-Master', 'Write-Ahead Log', 'WAL',
    'Change Data Capture', 'CDC', 'Event Sourcing', 'CQRS', 'PostgreSQL', 'MySQL',
    'MariaDB', 'SQL Server', 'Oracle Database', 'MongoDB', 'Cassandra', 'DynamoDB',
    'ClickHouse',
    'Elasticsearch', 'OpenSearch', 'Redis', 'Memcached', 'Kafka',
    'RabbitMQ', 'ETL', 'Batch Processing', 'Stream Processing',
    'Idempotent Consumer', 'Outbox Table', 'Optimistic Locking',
    'Pessimistic Locking', 'Deadlock'
  ],
  'System Design & Distributed Systems': [
    'Scalability', 'Horizontal Scaling', 'Vertical Scaling', 'High Availability',
    'Fault Tolerance', 'Resilience', 'Reliability', 'Durability', 'Latency',
    'Throughput', 'Bandwidth', 'SLA', 'SLO', 'SLI', 'Availability Zone',
    'Region', 'Multi-Region', 'Disaster Recovery', 'RPO', 'RTO', 'CAP Theorem',
    'Consistency', 'Availability', 'Partition Tolerance', 'Eventual Consistency',
    'Strong Consistency', 'Read-Your-Writes', 'Monolith', 'Modular Monolith',
    'Microservices', 'Serverless', 'Function as a Service',
    'Container Orchestration', 'Kubernetes', 'Docker', 'Pod', 'Deployment',
    'StatefulSet', 'DaemonSet', 'Ingress', 'Service', 'ConfigMap', 'Secret',
    'Namespace', 'Persistent Volume', 'Persistent Volume Claim', 'HPA', 'VPA',
    'Cluster Autoscaler', 'Node', 'Kubelet', 'etcd', 'Control Plane', 'Data Plane',
    'API Gateway', 'Load Balancer', 'CDN', 'Cache', 'Caching',
    'Cache Invalidation', 'Cache Stampede', 'Thundering Herd', 'Rate Limiting',
    'Circuit Breaker', 'Bulkhead', 'Backpressure', 'Queue', 'Message Broker',
    'Pub/Sub', 'Event-Driven Architecture', 'Event Sourcing', 'CQRS', 'Saga',
    'Outbox Pattern', 'Idempotency', 'Distributed Lock', 'Leader Election',
    'Consistent Hashing', 'Sharding', 'Replication', 'Partitioning', 'Failover',
    'Health Check', 'Graceful Degradation', 'Blue-Green Deployment',
    'Canary Deployment', 'Rolling Deployment', 'Feature Flag',
    'Chaos Engineering', 'Observability', 'Distributed Tracing', 'Metrics',
    'Logging', 'Alerting', 'Incident Response', 'Postmortem', 'SRE',
    'Error Budget', 'Capacity Planning', 'Load Testing', 'Stress Testing',
    'Soak Testing', 'Spike Testing'
  ],
  'Design Patterns & Architecture': [
    'Singleton', 'Factory Method', 'Abstract Factory', 'Builder', 'Prototype',
    'Adapter', 'Bridge', 'Composite', 'Decorator', 'Facade', 'Flyweight', 'Proxy',
    'Chain of Responsibility', 'Command', 'Interpreter', 'Iterator', 'Mediator',
    'Memento', 'Observer', 'State', 'Strategy', 'Template Method', 'Visitor',
    'Dependency Injection', 'Inversion of Control', 'Repository Pattern',
    'Unit of Work', 'Data Mapper', 'Active Record', 'MVC', 'MVP', 'MVVM',
    'Hexagonal Architecture', 'Clean Architecture', 'Onion Architecture',
    'Layered Architecture', 'Event-Driven Architecture', 'Microkernel Architecture',
    'Space-Based Architecture', 'Pipeline Architecture', 'Broker Pattern',
    'Blackboard Pattern', 'CQRS', 'Event Sourcing', 'Saga', 'Outbox Pattern',
    'Strangler Fig', 'Anti-Corruption Layer', 'BFF', 'Backend for Frontend',
    'Sidecar', 'Ambassador', 'Circuit Breaker', 'Bulkhead', 'Retry', 'Timeout',
    'Fallback', 'Rate Limiter', 'Idempotent Consumer', 'Domain-Driven Design',
    'DDD', 'Bounded Context', 'Aggregate', 'Entity', 'Value Object',
    'Domain Event', 'Service Layer', 'Context Mapping', 'Ubiquitous Language'
  ],
  'Cloud & DevOps': [
    'AWS', 'Azure', 'GCP', 'EC2', 'S3', 'Lambda', 'ECS', 'EKS',
    'RDS', 'DynamoDB', 'SQS', 'SNS',
    'API Gateway', 'IAM', 'VPC', 'Subnet', 'Security Group',
    'Load Balancer', 'Auto Scaling', 'CloudWatch', 'CloudFormation',
    'Terraform', 'Ansible', 'Helm', 'Kubernetes', 'Docker', 'Docker Compose',
    'Jenkins', 'GitLab CI', 'GitHub Actions', 'Argo CD', 'CI/CD',
    'Continuous Integration', 'Continuous Delivery', 'Continuous Deployment',
    'DevOps', 'GitOps', 'SRE', 'Infrastructure as Code', 'IaC',
    'Configuration Management', 'Immutable Infrastructure', 'Observability',
    'Prometheus', 'Grafana', 'Datadog', 'ELK Stack',
    'Elasticsearch', 'Logstash', 'Kibana', 'OpenTelemetry', 'Jaeger', 'Zipkin',
    'Incident Management', 'Runbook', 'Postmortem', 'Error Budget',
    'Service Level Objective', 'Service Level Indicator', 'Chaos Engineering',
    'Capacity Planning', 'Autoscaling',
    'Horizontal Pod Autoscaler', 'Vertical Pod Autoscaler',
    'Cluster Autoscaler', 'Secrets Management', 'HashiCorp Vault', 'AWS KMS',
    'IAM Role', 'IAM Policy', 'Least Privilege', 'Zero Trust'
  ],
  'Messaging & Streaming': [
    'Kafka', 'Apache Kafka', 'Kafka Connect', 'Kafka Streams', 'ZooKeeper',
    'RabbitMQ', 'AMQP', 'MQTT', 'ActiveMQ',
    'Amazon SQS', 'Amazon SNS', 'Google Pub/Sub',
    'Redis Pub/Sub', 'Redis Streams', 'Message Queue',
    'Message Broker', 'Pub/Sub', 'Producer', 'Consumer', 'Consumer Group',
    'Offset', 'Partition', 'Topic', 'Dead Letter Queue', 'DLQ', 'Retry Queue',
    'Backpressure', 'At-Least-Once', 'At-Most-Once', 'Exactly-Once',
    'Idempotent Consumer', 'Event Streaming', 'Stream Processing',
    'Batch Processing', 'Event Sourcing', 'Outbox Pattern',
    'Change Data Capture', 'CDC', 'Schema Registry', 'Avro', 'Protobuf',
    'JSON Schema'
  ],
  'Security': [
    'Authentication', 'Authorization', 'OAuth 2.0', 'OpenID Connect', 'OIDC',
    'JWT', 'SAML', 'SSO', 'RBAC', 'ABAC', 'ACL', 'mTLS', 'TLS', 'SSL',
    'Certificate', 'Certificate Authority', 'Public Key', 'Private Key',
    'Symmetric Encryption', 'Asymmetric Encryption', 'AES', 'RSA',
    'Hashing', 'Salt', 'bcrypt', 'HMAC', 'Digital Signature',
    'Secret Management', 'HashiCorp Vault', 'KMS', 'SQL Injection', 'XSS',
    'CSRF', 'SSRF', 'RCE', 'Path Traversal', 'Directory Traversal',
    'Insecure Deserialization', 'Broken Access Control', 'OWASP Top 10', 'OWASP',
    'SAST', 'DAST', 'Dependency Scanning', 'Penetration Testing',
    'Threat Modeling', 'Security Audit', 'Zero Trust', 'Least Privilege',
    'Defense in Depth', 'CVE', 'Security Headers', 'CSP',
    'Content Security Policy', 'HSTS', 'Rate Limiting', 'WAF',
    'Web Application Firewall', 'DDoS',
    'Secrets Rotation', 'Key Rotation', 'Audit Log'
  ],
  'Testing & QA': [
    'Unit Test', 'Integration Test', 'End-to-End Test', 'E2E Test', 'Smoke Test',
    'Regression Test', 'Acceptance Test', 'TDD', 'BDD', 'ATDD', 'Test Coverage',
    'Code Coverage', 'Branch Coverage', 'Mutation Testing', 'Mock', 'Stub', 'Spy',
    'Fixture', 'Test Double', 'Testcontainers', 'JUnit', 'Mockito', 'AssertJ',
    'Selenium', 'Playwright', 'JMeter', 'Gatling', 'k6',
    'Load Testing', 'Stress Testing', 'Soak Testing', 'Spike Testing',
    'Chaos Testing', 'Contract Testing', 'Pact', 'Fuzz Testing', 'Property-Based Testing', 'Performance Testing', 'Benchmark',
    'Test Plan', 'Test Case', 'Test Suite', 'CI Pipeline', 'Static Analysis',
    'Linter', 'Code Review', 'Pull Request', 'Merge Request'
  ],
  'Networking & Protocols': [
    'TCP', 'UDP', 'IP', 'IPv4', 'IPv6', 'HTTP', 'HTTPS', 'HTTP/2', 'HTTP/3',
    'QUIC', 'DNS', 'CDN', 'Load Balancer', 'Reverse Proxy',
    'Forward Proxy', 'WebSocket', 'Server-Sent Events', 'SSE', 'gRPC', 'REST',
    'GraphQL', 'Webhook', 'Long Polling', 'Short Polling', 'Message Queue',
    'Pub/Sub', 'AMQP', 'MQTT', 'SMTP', 'SSH', 'TLS',
    'SSL', 'mTLS', 'TCP/IP', 'OSI Model', 'Socket', 'Port',
    'NAT', 'Firewall', 'VPN', 'Subnet', 'CIDR', 'Routing', 'Broadcast'
  ],
  'OS & Runtime': [
    'Linux', 'Unix', 'macOS', 'Kernel', 'User Space',
    'System Call', 'Process', 'Thread', 'Coroutine', 'Virtual Thread',
    'Event Loop', 'Non-Blocking I/O', 'Asynchronous I/O', 'Memory Management',
    'Virtual Memory', 'Page Cache', 'Heap', 'Stack', 'Garbage Collection',
    'Reference Counting', 'File Descriptor', 'File System',
    'Namespace', 'Cgroup', 'cgroups', 'Container', 'Virtual Machine',
    'Hypervisor', 'systemd', 'Cron', 'Environment Variable', 'Signal', 'Semaphore', 'Mutex',
    'Spinlock', 'Deadlock', 'Race Condition', 'Context Switch', 'Scheduler',
    'Load Average'
  ],
  'Data Structures & Algorithms': [
    'Array', 'Dynamic Array', 'Linked List', 'Singly Linked List',
    'Doubly Linked List', 'Stack', 'Queue', 'Deque', 'Priority Queue', 'Hash Map',
    'Hash Table', 'Hash Set', 'Tree', 'Binary Tree', 'Binary Search Tree',
    'AVL Tree', 'Red-Black Tree', 'B-Tree', 'B+ Tree', 'Heap', 'Min Heap',
    'Max Heap', 'Trie', 'Graph', 'Directed Graph', 'Undirected Graph', 'DAG',
    'Directed Acyclic Graph', 'Adjacency List', 'Adjacency Matrix', 'BFS',
    'Breadth-First Search', 'DFS', 'Depth-First Search', 'Dijkstra',
    'Bellman-Ford', 'Floyd-Warshall', 'A* Search', 'Topological Sort',
    'Union Find', 'Disjoint Set', 'Segment Tree', 'Fenwick Tree',
    'Binary Indexed Tree', 'Dynamic Programming', 'Memoization', 'Tabulation',
    'Greedy', 'Backtracking', 'Divide and Conquer', 'Binary Search',
    'Two Pointers', 'Sliding Window', 'Recursion', 'Bit Manipulation', 'Big O',
    'Time Complexity', 'Space Complexity', 'Amortized Analysis', 'Sorting',
    'Quick Sort', 'Merge Sort', 'Heap Sort', 'Counting Sort', 'Radix Sort',
    'Stable Sort', 'In-Place Algorithm', 'Graph Traversal', 'Shortest Path',
    'Minimum Spanning Tree', 'Kruskal', 'Prim', 'Maximum Flow', 'Network Flow',
    'String Matching', 'KMP', 'Rabin-Karp', 'Regular Expression', 'NP-Complete',
    'Approximation Algorithm'
  ],
  // Java interviews touch the frontend only at the integration boundary.
  'Frontend & Web': [
    'HTML', 'CSS', 'JavaScript', 'TypeScript', 'React', 'Angular', 'Vue.js',
    'Thymeleaf', 'SSR', 'CSR', 'Single Page Application', 'SPA', 'DOM', 'npm'
  ],
  'Tools & Workflow': [
    'Git', 'GitHub', 'GitLab', 'Bitbucket', 'Jira', 'Confluence', 'Postman',
    'IntelliJ IDEA', 'SonarQube', 'Semantic Versioning', 'Monorepo',
    'Trunk-Based Development', 'Feature Branch', 'Git Flow', 'Pull Request',
    'Merge Request', 'Code Review', 'Pair Programming', 'Agile', 'Scrum',
    'Kanban', 'Sprint', 'Backlog', 'User Story', 'Retrospective', 'Stand-up',
    'Definition of Done'
  ]
}

const CORE_GROUPS = new Set([
  'Backend & APIs',
  'Java & JVM',
  'Databases & Data',
  'System Design & Distributed Systems',
  'Design Patterns & Architecture'
])

function flattenVocab(groups: Record<string, string[]>): string[] {
  const seen = new Set<string>()
  const list: string[] = []
  for (const terms of Object.values(groups)) {
    for (const term of terms) {
      const key = term.trim().toLowerCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      list.push(term.trim())
    }
  }
  return list
}

const BUILTIN_TECH_VOCAB = flattenVocab(TECH_VOCAB_GROUPS)
const CORE_TECH_VOCAB = flattenVocab(Object.fromEntries(
  Object.entries(TECH_VOCAB_GROUPS).filter(([name]) => CORE_GROUPS.has(name))
))

function extraVocabulary(): Array<{ content: string; sounds_like?: string[] }> {
  const raw = process.env.SPEECHMATICS_ADDITIONAL_VOCAB?.trim()
  if (!raw) return []
  const seen = new Set<string>()
  const result: Array<{ content: string; sounds_like?: string[] }> = []
  for (const part of raw.split(/[\n;,]+/)) {
    const [content, ...likes] = part.split('|').map(value => value.trim()).filter(Boolean)
    if (!content || content.length > 100 || seen.has(content.toLowerCase())) continue
    seen.add(content.toLowerCase())
    result.push({ content, ...(likes.length ? { sounds_like: likes.slice(0, 5) } : {}) })
  }
  return result.slice(0, 200)
}

function itVocabulary(): Array<{ content: string; sounds_like?: string[] }> {
  // Full gives the broadest coverage (still below Speechmatics' 1,000-item
  // guidance); core keeps only backend/Java/DB/system-design/patterns for
  // faster first-session initialization. The provider caches identical lists.
  const profile = process.env.SPEECHMATICS_VOCAB_PROFILE?.trim() || 'full'
  const source = profile === 'core' ? CORE_TECH_VOCAB : BUILTIN_TECH_VOCAB
  // Speechmatics recommends staying at/under 1,000 custom entries. Dedupe
  // account-specific terms against the built-in dictionary as well.
  const seen = new Set(source.map((term) => term.toLowerCase()))
  const extra = extraVocabulary().filter((item) => !seen.has(item.content.toLowerCase()))
  return [...source.map(content => ({ content })), ...extra].slice(0, 1000)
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
