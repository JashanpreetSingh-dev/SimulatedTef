
export type TEFSection = 'OralComprehension' | 'WrittenComprehension' | 'OralExpression' | 'WrittenExpression';

export interface Question {
  id: string;
  type: 'multiple-choice';
  question: string;
  options: string[];
  correctAnswer: number;
  explanation: string;
}

// Reading/Listening Question (stored in MongoDB)
export interface ReadingListeningQuestion {
  questionId: string; // Unique question identifier (e.g., "reading_1_q1")
  taskId: string; // Foreign key to task (references task.taskId)
  type: 'reading' | 'listening'; // Question type (only for MCQ questions)
  questionNumber: number; // Question number within task (1-40)
  question: string; // Question text
  questionText?: string; // Optional: Question-specific text/passage (for reading questions that reference specific parts)
  options: string[]; // Array of exactly 4 answer options
  /** Length 4 when present; order = A,B,C,D. When set, UI shows options as images (e.g. listening Section 1 "quel dessin"). */
  optionImageUrls?: string[];
  /** Composite image shown above the question (e.g. "quel dessin" with drawings labeled A-D). */
  questionImage?: string;
  correctAnswer: number; // Index 0-3 indicating correct option
  explanation: string; // Explanation of why the correct answer is right
  audioId?: string; // Optional: Reference to AudioItem for listening questions
  transcriptFr?: string; // French transcript for this question's audio segment
  transcriptEn?: string; // English translation of transcript
  vocabHints?: string; // Vocabulary hints (comma-separated)
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdsCounter {
  acknowledge: string;
  defend: string;
  solve: string;
  fullResponse: string;
}

export interface TEFTask {
  id: number;
  section: string;
  prompt: string;
  title?: string | null;
  theme?: string;
  themeCategory?: string;
  image: string;
  time_limit_sec: number;
  difficulty: string;
  suggested_questions?: string[];
  expanded_questions?: string[];
  counter_arguments?: string[];
  suggested_counters?: AdsCounter[];
}

export interface WrittenTask {
  id: string;
  section: 'A' | 'B';
  subject: string;
  instruction: string;
  minWords: number;
  modelAnswer?: string; // Model answer from knowledge base
}

export interface ExamScenario {
  id: string;
  title: string;
  section: TEFSection;
  content: string; 
  audioUrl?: string; 
  questions?: Question[];
  tasks?: string[]; 
  officialTasks?: {
    partA: TEFTask;
    partB: TEFTask;
  };
}

// Reading Task (stored in MongoDB)
export interface ReadingTask {
  taskId: string; // Unique identifier
  type: 'reading';
  prompt: string; // Main instruction/prompt
  content: string; // Reading passage text
  timeLimitSec: number; // Time limit in seconds, typically 3600 for 60 minutes
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// Listening Task (stored in MongoDB)
export interface ListeningTask {
  taskId: string; // Unique identifier
  type: 'listening';
  prompt: string; // Main instruction/prompt
  audioUrl: string; // Audio file path
  timeLimitSec: number; // Time limit in seconds, typically 2400 for 40 minutes
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// Base Task interface (unified for all types)
export interface Task {
  taskId: string; // Unique identifier
  type: 'oralA' | 'oralB' | 'reading' | 'listening';
  prompt: string; // Main instruction/prompt
  timeLimitSec: number;
  
  // Type-specific content (only one will be populated based on type)
  image?: string; // For oralA/oralB - image path
  content?: string; // For reading - passage text
  audioUrl?: string; // For listening - audio file path
  
  // Type-specific data
  suggested_questions?: string[]; // For oralA only
  counter_arguments?: string[]; // For oralB only
  
  // Metadata
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// Normalized question result entry (stored in database)
export interface NormalizedQuestionResult {
  questionId: string;
  userAnswer: number; // Selected answer index (-1 if not answered)
  isCorrect: boolean;
}

// MCQ Result with question-by-question breakdown
export interface MCQResult {
  taskId: string;
  answers: number[]; // User's selected answers (40 answers for Reading/Listening)
  score: number; // Score out of 40 (number of correct answers)
  totalQuestions: number; // Always 40 for Reading/Listening
  questionResults: Array<NormalizedQuestionResult>; // Normalized question results (only questionId, userAnswer, isCorrect)
}

export interface UpgradedSentence {
  weak: string;
  better: string;
  why: string;
}

export interface ArgumentBreakdownItem {
  examiner_said: string;          // French: what the examiner said (counter-argument or key point raised)
  candidate_said: string | null;  // French: verbatim quote from candidate's transcript, or null if not addressed
  ideal_response: string | null;  // French: model response shown only when quality is not 'strong'
  quality: 'strong' | 'adequate' | 'weak' | 'missing';
  feedback: string;               // English: short tip or confirmation
}

export type RubricQuality = 'strong' | 'adequate' | 'weak' | 'missing';

export interface WrittenArgumentBreakdownItem {
  candidate_said: string | null;      // French: verbatim quote of the argument from the letter (null when quality is 'missing')
  ideal_development: string | null;   // French: model development, shown only when quality is not 'strong'
  quality: RubricQuality;
  feedback: string;                   // English: short tip or confirmation
}

export interface FaitDiversDimension {
  quality: RubricQuality;
  evidence: string | null;            // French: verbatim quote from Section A supporting the rating (null if missing)
  feedback: string;                   // English: short tip or confirmation
}

export interface FaitDiversBreakdown {
  journalistic_register: FaitDiversDimension;
  factual_density: FaitDiversDimension;
  past_tense_accuracy: FaitDiversDimension;
  paragraph_structure: FaitDiversDimension;
  narrative_continuity: FaitDiversDimension;
}

export interface EvaluationResult {
  score: number;           // Overall TEF score (0-699) - Full TEF scoring scale
  clbLevel: string;        // Canadian Language Benchmark - single level only (e.g., "CLB 7", "CLB 5") - NO RANGES
  cecrLevel: string;       // CECR level - single level only (A1, A2, B1, B2, C1, or C2) - NO RANGES
  feedback: string;
  strengths: string[];
  weaknesses: string[];
  grammarNotes: string;
  vocabularyNotes: string;
  // Enhanced fields
  overall_comment?: string;
  criteria?: Record<string, any>;  // Individual criterion scores (0-10 each) for detailed breakdown
  top_improvements?: string[];
  upgraded_sentences?: UpgradedSentence[];
  model_answer?: string;
  // Written Expression specific - structured by section
  model_answer_sectionA?: string;  // Model answer for Section A (fait divers)
  model_answer_sectionB?: string;   // Model answer for Section B (argumentation)
  corrections_sectionA?: UpgradedSentence[];  // Corrections for Section A
  corrections_sectionB?: UpgradedSentence[];  // Corrections for Section B
  // EO2 (Section B) specific - argument-by-argument breakdown
  argument_breakdown?: ArgumentBreakdownItem[];
  // EO1 (Section A) specific - AI-counted questions
  actual_questions_count?: number;  // Number of relevant questions counted by Gemini in EO1
  // WrittenExpression specific - AI-counted words
  actual_word_count_sectionA?: number;  // Word count for Section A (fait divers)
  actual_word_count_sectionB?: number;  // Word count for Section B (argumentation)
  // WrittenExpression Section A - fait-divers quality rubric (dimension-level breakdown)
  fait_divers_breakdown_sectionA?: FaitDiversBreakdown | null;
  // WrittenExpression Section B - per-argument quality breakdown (parallel to EO2 argument_breakdown)
  argument_breakdown_sectionB?: WrittenArgumentBreakdownItem[];
}

export interface UserResponse {
  scenarioId: string;
  section: TEFSection;
  textResponse?: string;
  audioBlob?: Blob;
  mcqAnswers?: number[];
}

// MongoDB Specific Types
export interface MongoDocument {
  _id?: string;
  userId: string;
  createdAt: string;
  updatedAt: string;
}

// Task reference types (imported from types/task.ts)
import type { TaskReference, TaskType, NormalizedTask } from './types/task';
export type { TaskReference, TaskType, NormalizedTask };

// Module-specific data structures
export interface OralExpressionData {
  type: 'oralExpression';
  // Note: Transcript is stored at top-level (result.transcript), not duplicated here
  // Evaluation is stored at top-level (result.evaluation), not duplicated here
  // For full mode, transcript contains both sections separated by "Section B" marker
  // No need for sectionA/sectionB - use top-level transcript and evaluation instead
}

export interface WrittenExpressionData {
  type: 'writtenExpression';
  // For complete exams or mock exams: both sections
  sectionA?: {
    text: string;
    result?: EvaluationResult;
  };
  sectionB?: {
    text: string;
    result?: EvaluationResult;
  };
  // For practice partA/partB: only relevant section
}

export interface MCQData {
  type: 'mcq';
  // Full answer array for quick access
  answers: number[]; // 40 answers
  // Normalized for querying/analysis
  questionResults: Array<{
    questionId: string;
    userAnswer: number;
    isCorrect: boolean;
  }>;
  score: number; // Out of 40
  totalQuestions: number; // Always 40
}

export type ModuleData = OralExpressionData | WrittenExpressionData | MCQData;

// ============================================================================
// LIST VIEW RESPONSE TYPES - Flat structures for list endpoints
// Avoid nested fields, only include what's needed for display
// ============================================================================

/**
 * Result list item - flat structure for list views
 * All evaluation data is flattened to top level (no nested evaluationSummary/evaluation)
 */
export interface ResultListItem {
  // Core identification
  _id: string;
  resultType: 'practice' | 'mockExam' | 'assignment';
  mode: 'partA' | 'partB' | 'full';
  module: 'oralExpression' | 'writtenExpression' | 'reading' | 'listening';
  
  // Display fields
  title: string;
  timestamp: number;
  createdAt: string;
  
  // Task references (for task numbers display)
  taskReferences: {
    taskA?: { taskId: string; type: string };
    taskB?: { taskId: string; type: string };
  };
  
  // Evaluation data (flattened from evaluationSummary or evaluation)
  score?: number; // Flattened from evaluationSummary.score or evaluation.score
  clbLevel?: string; // Flattened from evaluationSummary.clbLevel or evaluation.clbLevel
  cecrLevel?: string; // Flattened from evaluationSummary.cecrLevel or evaluation.cecrLevel
  
  // MCQ-specific (for reading/listening, flattened from moduleData)
  mcqScore?: number; // Flattened from moduleData.score
  mcqTotalQuestions?: number; // Flattened from moduleData.totalQuestions
  
  // Optional references
  assignmentId?: string;
  recordingId?: string; // For audio icon display
  isLoading?: boolean;
}

/**
 * Assignment list item - flat structure for list views
 * Avoids nested fields like settings.numberOfQuestions -> numberOfQuestions
 */
export interface AssignmentListItem {
  assignmentId: string;
  title: string;
  type: 'reading' | 'listening';
  status: 'draft' | 'published';
  prompt: string; // Truncated to 200 chars for list view
  numberOfQuestions: number; // Flattened from settings.numberOfQuestions
  questionCount?: number; // Flattened from questionIds.length
  createdAt: string;
  creatorName?: string;
  isOwner?: boolean; // Computed on backend
}

/**
 * Batch list item - flat structure for list views
 * Avoids nested arrays like studentIds (uses studentCount instead)
 */
export interface BatchListItem {
  batchId: string;
  name: string;
  studentCount: number; // Computed from studentIds.length (not the array itself)
  createdAt: string;
  assignmentCount?: number; // From separate query/aggregation
}

/**
 * Batch assignment list item - flat structure for list views
 * Includes minimal assignment info without full assignment object
 */
export interface BatchAssignmentListItem {
  batchAssignmentId: string;
  batchId: string;
  assignmentId: string;
  assignedAt: string;
  // Flattened assignment fields (from joined assignment)
  assignmentTitle?: string;
  assignmentType?: 'reading' | 'listening';
  assignmentStatus?: 'draft' | 'published';
}

// Voting types for Speaking results
export type VoteType = 'upvote' | 'downvote';
export type DownvoteReason = 'inaccurate_score' | 'poor_feedback' | 'technical_issue';

export interface UserVote {
  userId: string;
  vote: VoteType;
  reason?: DownvoteReason;
  timestamp: string;
}

export interface ResultVotes {
  upvotes: number;
  downvotes: number;
  downvoteReasons: {
    inaccurate_score: number;
    poor_feedback: number;
    technical_issue: number;
  };
  userVotes: UserVote[];
}

export interface SavedResult extends MongoDocument {
  // Core identification
  resultType: 'practice' | 'mockExam' | 'assignment';
  mode: 'partA' | 'partB' | 'full';
  module: 'oralExpression' | 'writtenExpression' | 'reading' | 'listening';
  mockExamId?: string; // Only present for mockExam results
  assignmentId?: string; // Only present for assignment results
  title: string;
  timestamp: number;
  
  // Task references (normalized)
  taskReferences: {
    taskA?: TaskReference; // { taskId: string, type: 'oralA' | 'writtenA' | 'reading' }
    taskB?: TaskReference; // { taskId: string, type: 'oralB' | 'writtenB' | 'listening' }
  };
  
  // Evaluation results (unified)
  evaluation: EvaluationResult;
  
  // Module-specific data (discriminated union)
  // For oral expression: not needed (transcript/evaluation at top level)
  // For written expression: contains sectionA/sectionB.text (written responses)
  // For MCQ: contains answers and question results
  moduleData?: ModuleData;
  
  // Common optional fields
  recordingId?: string;
  transcript?: string;
  isLoading?: boolean; // Flag to indicate if evaluation is still in progress
  evaluationProgress?: number; // 0-100 while isLoading; client-side only
  
  // AI cost tracking
  aiCost?: number; // Total AI cost in USD for this evaluation
  aiTokens?: { prompt?: number; transcriptionPrompt?: number; evalPrompt?: number; completion: number }; // Token counts across all AI calls

  // Voting (for oral expression results)
  votes?: ResultVotes; // Vote scope determined by result.mode (full, partA, partB)
  
  // Legacy fields (deprecated, kept for backward compatibility during transition)
  taskPartA?: TEFTask;
  taskPartB?: TEFTask;
  readingResult?: MCQResult;
  listeningResult?: MCQResult;
  oralExpressionResult?: {
    clbLevel: number;
    feedback: string;
    strengths: string[];
    weaknesses: string[];
  };
  writtenExpressionResult?: {
    sectionA: {
      text: string;
      task: WrittenTask;
      result?: EvaluationResult;
    };
    sectionB: {
      text: string;
      task: WrittenTask;
      result?: EvaluationResult;
    };
  };
}

export interface UserProfile extends MongoDocument {
  firstName: string;
  email: string;
  targetLevel: string;
  totalSessions: number;
  streakDays: number;
  averageScore: string;
}

// Assignment Types
export type AssignmentStatus = 'draft' | 'published';
export type AssignmentType = 'reading' | 'listening';

export interface AssignmentSettings {
  numberOfQuestions: number; // Number of questions to generate (typically 40)
  sections?: string[]; // Optional: Specific sections to include (e.g., ['A', 'B', 'C'] for reading)
  timeLimitSec?: number; // Optional: Custom time limit (practice mode typically has no limit)
  theme?: string; // Optional: Theme for question generation
}

export interface Assignment {
  assignmentId: string; // Unique identifier
  type: AssignmentType; // 'reading' | 'listening'
  title: string; // Assignment title (can be AI-generated if not provided)
  prompt: string; // Teacher's prompt for AI generation
  settings: AssignmentSettings; // Assignment settings
  status: AssignmentStatus; // 'draft' | 'published'
  createdBy: string; // User ID of creator
  creatorName?: string; // Name of creator (for display)
  orgId?: string; // Organization ID for org-wide visibility
  taskId?: string; // Reference to ReadingTask or ListeningTask
  questionIds?: string[]; // References to generated questions
  createdAt: string;
  updatedAt: string;
}

// Batch Types
export interface Batch {
  batchId: string; // Unique identifier (batch_1, batch_2, ...)
  name: string; // Batch name (required)
  professorId: string; // Clerk user ID of owner
  orgId: string; // Organization ID
  studentIds: string[]; // Array of student Clerk user IDs
  createdAt: string;
  updatedAt: string;
}

// BatchAssignment Types
export interface BatchAssignment {
  batchAssignmentId: string; // Unique identifier
  batchId: string; // Reference to batch
  assignmentId: string; // Reference to assignment (from assessment bank)
  assignedBy: string; // Professor ID who assigned it
  assignedAt: string; // ISO timestamp
  orgId: string; // Organization ID (for filtering)
}

/** Daily revision ritual (TEF-focused) — server-generated deck */
export type DailyRitualCardType = 'vocab' | 'grammar';

export interface DailyRitualVocabCard {
  id: string;
  type: 'vocab';
  /** French headword or expression */
  lemma: string;
  /** One short line in English (gloss or meaning) */
  englishLine: string;
  /** One French sentence — item in context */
  contextSentence: string;
  /** One short French line — nuance or usage */
  explanation: string;
  registerNote?: string;
}

/** Grammar example: French sentence + English gloss (required for ritual cards). */
export interface DailyRitualGrammarExample {
  french: string;
  english: string;
}

export interface DailyRitualGrammarCard {
  id: string;
  type: 'grammar';
  /** Short French label */
  title: string;
  /** One short line in English — headline gloss of the rule */
  englishLine: string;
  /** One short French line — the rule */
  ruleSummary: string;
  /** English explanation of the rule (not just a gloss — full parallel explanation) */
  ruleSummaryEnglish: string;
  /** 1–2 examples, each with French + English */
  examples: DailyRitualGrammarExample[];
  commonPitfall?: string;
  /** English explanation of the pitfall (include when commonPitfall is set) */
  commonPitfallEnglish?: string;
}

export type DailyRitualCard = DailyRitualVocabCard | DailyRitualGrammarCard;