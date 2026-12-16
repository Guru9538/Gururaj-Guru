import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  ImagePlus,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { Student } from '../types';
import { sortClassLabels } from '../utils/attendanceLogic';
import { compressStudentPhotoBlob } from '../utils/avatars';
import { StudentAvatar } from '../components/StudentAvatar';

interface StudentsDirectoryPageProps {
  students: Student[];
  onUpdateStudent: (updated: Student) => void;
  onReplacePhoto: (studentId: string, photoDataUrl: string) => void;
  onDeleteBiometrics: (studentId: string) => void;
  onClearStudents: () => void;
  onGoToImport: () => void;
}

export const StudentsDirectoryPage: React.FC<StudentsDirectoryPageProps> = ({
  students,
  onUpdateStudent,
  onReplacePhoto,
  onDeleteBiometrics,
  onClearStudents,
  onGoToImport,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [classFilter, setClassFilter] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const PAGE_SIZE = 50;

  const classOptions = useMemo(() => {
    const set = new Set(students.map((s) => s.classLabel));
    return sortClassLabels(Array.from(set));
  }, [students]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return students.filter((s) => {
      if (classFilter !== 'ALL' && s.classLabel !== classFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.rollNo?.toLowerCase().includes(q) ?? false) ||
        s.parentPhone.toLowerCase().includes(q)
      );
    });
  }, [students, searchQuery, classFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedStudents = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, safePage]);

  const handlePhotoUpload = async (studentId: string, file: File | undefined) => {
    if (!file) return;
    try {
      const compressed = await compressStudentPhotoBlob(file, 200);
      if (compressed) {
        onReplacePhoto(studentId, compressed);
      }
    } catch {
      // Ignore invalid image errors gracefully
    }
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;
    if (!editingStudent.name.trim()) return;
    onUpdateStudent({
      ...editingStudent,
      name: editingStudent.name.trim(),
      className: editingStudent.className.trim(),
      section: editingStudent.section.trim().toUpperCase(),
      classLabel: `${editingStudent.className.trim()}${editingStudent.section.trim().toUpperCase()}`,
      parentPhone: editingStudent.parentPhone.trim(),
    });
    setEditingStudent(null);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative sm:w-64">
              <label htmlFor="directory-search" className="sr-only">
                Search directory
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="directory-search"
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Search name, ID, roll no, phone..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              />
            </div>

            <div>
              <label htmlFor="directory-class-filter" className="sr-only">
                Filter by class
              </label>
              <select
                id="directory-class-filter"
                value={classFilter}
                onChange={(e) => {
                  setClassFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
              >
                <option value="ALL">
                  All Classes ({classOptions.length})
                </option>
                {classOptions.map((cls) => (
                  <option key={cls} value={cls}>
                    Class {cls}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs font-medium text-slate-600 tabular-nums">
              Showing {filtered.length} of {students.length} students
            </p>
            {students.length > 0 && (
              confirmClearAll ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onClearStudents();
                      setConfirmClearAll(false);
                      setClassFilter('ALL');
                      setSearchQuery('');
                    }}
                    className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                  >
                    Confirm Remove All
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Remove Demo / Clear List</span>
                </button>
              )
            )}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <Users className="h-9 w-9 text-slate-300" aria-hidden="true" />
            <p className="mt-3 text-sm font-semibold text-slate-800">
              {students.length === 0 ? 'No students enrolled yet' : 'No matching students found'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {students.length === 0
                ? 'Upload your school Excel (.xlsx/.xls) or CSV roster from PG to Class 10.'
                : 'Try adjusting your search query or switching the class filter.'}
            </p>
            {students.length === 0 ? (
              <button
                type="button"
                onClick={onGoToImport}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#1E3A8A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#172E6E]"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Upload Excel in Import &amp; Enroll</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setClassFilter('ALL');
                }}
                className="mt-4 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Student ID</th>
                  <th className="px-4 py-3">Class</th>
                  <th className="px-4 py-3">Parent Phone</th>
                  <th className="px-4 py-3">Biometric Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedStudents.map((student) => (
                  <tr key={student.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <StudentAvatar src={student.photoUrl} name={student.name} size="md" />
                        <span className="font-medium text-slate-900">{student.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      <span>{student.id}</span>
                      {student.rollNo && (
                        <span className="block text-[11px] text-slate-400">Roll: {student.rollNo}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-700 whitespace-nowrap">
                      Class {student.classLabel}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {student.parentPhone}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {student.biometricEnrolled ? (
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Enrolled</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
                          Biometrics Removed
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingStudent({ ...student })}
                          aria-label={`Edit ${student.name}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </button>

                        <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
                          <ImagePlus className="h-3.5 w-3.5 text-[#1E3A8A]" aria-hidden="true" />
                          <span>Replace Photo</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => handlePhotoUpload(student.id, e.target.files?.[0])}
                            className="sr-only"
                          />
                        </label>

                        {confirmDeleteId === student.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                onDeleteBiometrics(student.id);
                                setConfirmDeleteId(null);
                              }}
                              className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={!student.biometricEnrolled}
                            onClick={() => setConfirmDeleteId(student.id)}
                            aria-label={`Delete biometrics for ${student.name}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Delete Biometrics</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {safePage} of {totalPages} ({(safePage - 1) * PAGE_SIZE + 1}–
                  {Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length})
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Edit Student Modal */}
      {editingStudent && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-student-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 id="edit-student-title" className="text-base font-semibold text-slate-900">
                Edit Student Profile ({editingStudent.id})
              </h3>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                aria-label="Close modal"
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="mt-4 space-y-4">
              <div>
                <label htmlFor="edit-name" className="mb-1 block text-xs font-semibold text-slate-700">
                  Full Name
                </label>
                <input
                  id="edit-name"
                  type="text"
                  required
                  value={editingStudent.name}
                  onChange={(e) =>
                    setEditingStudent({ ...editingStudent, name: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-class" className="mb-1 block text-xs font-semibold text-slate-700">
                    Class
                  </label>
                  <input
                    id="edit-class"
                    type="text"
                    required
                    value={editingStudent.className}
                    onChange={(e) =>
                      setEditingStudent({ ...editingStudent, className: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                  />
                </div>
                <div>
                  <label htmlFor="edit-section" className="mb-1 block text-xs font-semibold text-slate-700">
                    Section
                  </label>
                  <input
                    id="edit-section"
                    type="text"
                    required
                    value={editingStudent.section}
                    onChange={(e) =>
                      setEditingStudent({ ...editingStudent, section: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="edit-phone" className="mb-1 block text-xs font-semibold text-slate-700">
                  Parent Phone
                </label>
                <input
                  id="edit-phone"
                  type="text"
                  required
                  value={editingStudent.parentPhone}
                  onChange={(e) =>
                    setEditingStudent({ ...editingStudent, parentPhone: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-[#1E3A8A] focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/20"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingStudent(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#1E3A8A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#172E6E]"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
