import React, { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { Button } from '../ui/Button';
import { UniversalScanner } from '../ui/UniversalScanner';
import { ReadingSessionModal } from './ReadingSessionModal';
import { ReturnItemModal } from './ReturnItemModal';
import { X, BookOpen, Package, Scan, AlertCircle } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';

interface Book {
  id: string;
  title: string;
  author: string;
  cover_image_url: string;
  custom_cover_url: string | null;
  borrowed_at: string;
  student_book_id: string;
}

interface Material {
  id: string;
  title: string;
  description: string;
  photo_url: string;
  loaned_at: string;
  blink_code: string;
  material_loan_id: string;
}

interface StudentBibliotheekModalProps {
  studentId: string;
  /** Set on the public WebWijzer login; absent in the teacher preview. */
  accessHash?: string;
  onClose: () => void;
}

export function StudentBibliotheekModal({ studentId, accessHash, onClose }: StudentBibliotheekModalProps) {
  const [hash, setHash] = useState<string | null>(accessHash ?? null);
  const [books, setBooks] = useState<Book[]>([]);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [loading, setLoading] = useState(true);
  const [showScanner, setShowScanner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannedItem, setScannedItem] = useState<{id: string; type: 'book' | 'material'; title: string} | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [selectedMaterial, setMaterial] = useState<Material | null>(null);
  const [showReadingModal, setShowReadingModal] = useState(false);
  const [showReturnModal, setShowReturnModal] = useState(false);

  // Public login passes the hash; in the teacher preview it is read from the student.
  useEffect(() => {
    if (accessHash) {
      setHash(accessHash);
      return;
    }
    supabase
      .from('students')
      .select('access_hash')
      .eq('id', studentId)
      .maybeSingle()
      .then(({ data }) => {
        if (data?.access_hash) {
          setHash(data.access_hash);
        } else {
          setError('Fout bij ophalen van items');
          setLoading(false);
        }
      });
  }, [studentId, accessHash]);

  useEffect(() => {
    if (hash) fetchBibliotheek(hash);
  }, [hash]);

  const fetchBibliotheek = async (studentHash: string) => {
    try {
      setLoading(true);

      const { data, error: libraryError } = await supabase.rpc('webwijzer_library', { p_hash: studentHash });

      if (libraryError) throw libraryError;

      const library = data as { books: Book[]; materials: Material[] } | null;
      setBooks(library?.books ?? []);
      setMaterials(library?.materials ?? []);
    } catch (error) {
      console.error('Error fetching bibliotheek:', error);
      setError('Fout bij ophalen van items');
    } finally {
      setLoading(false);
    }
  };

  const handleScan = async (code: string) => {
    if (!hash) return;

    try {
      setError(null);
      setConfirming(true);

      const { data, error: findError } = await supabase.rpc('webwijzer_library_find', {
        p_hash: hash,
        p_code: code
      });

      if (findError) throw findError;

      const found = data as {
        type: 'book' | 'material';
        id: string;
        title: string;
        available: boolean;
        already_borrowed: boolean;
      } | null;

      if (!found) {
        setError('Boek of materiaal niet gevonden');
      } else if (found.already_borrowed) {
        setError('Je hebt dit al geleend');
      } else if (!found.available) {
        setError(found.type === 'book' ? 'Boek is niet beschikbaar' : 'Materiaal is niet beschikbaar');
      } else {
        setScannedItem({ id: found.id, type: found.type, title: found.title });
      }
    } catch (error) {
      console.error('Error processing scan:', error);
      setError('Fout bij scannen');
    } finally {
      setConfirming(false);
    }
  };

  const handleConfirm = async () => {
    if (!scannedItem || !hash) return;

    try {
      setConfirming(true);
      setError(null);

      const { data, error: borrowError } = await supabase.rpc('webwijzer_library_borrow', {
        p_hash: hash,
        p_type: scannedItem.type,
        p_item_id: scannedItem.id
      });

      if (borrowError) throw borrowError;

      const status = (data as { status: string }).status;
      if (status !== 'ok') {
        setError(
          status === 'already_borrowed' ? 'Je hebt dit al geleend'
            : status === 'unavailable' ? 'Dit is niet meer beschikbaar'
            : 'Niet gevonden'
        );
        return;
      }

      setShowScanner(false);
      setScannedItem(null);
      fetchBibliotheek(hash);
    } catch (error) {
      console.error('Error confirming item:', error);
      setError('Fout bij toevoegen');
    } finally {
      setConfirming(false);
    }
  };

  const handleCancelScan = () => {
    setScannedItem(null);
    setError(null);
  };

  const handleBookClick = (book: Book) => {
    setSelectedBook(book);
  };

  const handleMaterialClick = (material: Material) => {
    setMaterial(material);
  };

  const handleStartReading = () => {
    if (selectedBook) {
      setShowReadingModal(true);
    }
  };

  const handleReturnBook = () => {
    if (selectedBook) {
      setShowReturnModal(true);
    }
  };

  const handleReturnMaterial = () => {
    if (selectedMaterial) {
      setShowReturnModal(true);
    }
  };

  const handleReadingComplete = () => {
    setShowReadingModal(false);
    setSelectedBook(null);
    if (hash) fetchBibliotheek(hash);
  };

  const handleReturnComplete = () => {
    setShowReturnModal(false);
    setSelectedBook(null);
    setMaterial(null);
    if (hash) fetchBibliotheek(hash);
  };

  const modalRef = useFocusTrap(true);

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bibliotheek-modal-title"
    >
      <div ref={modalRef} className="bg-white rounded-lg shadow-xl max-w-4xl w-full max-h-[85vh] overflow-hidden flex flex-col">
        <header className="flex items-center justify-between p-6 border-b border-gray-200 flex-shrink-0">
          <h2 id="bibliotheek-modal-title" className="text-2xl font-bold text-gray-900">
            Mijn Bibliotheek
          </h2>
          <Button
            onClick={onClose}
            variant="ghost"
            className="p-2"
            data-close-modal="true"
            aria-label="Bibliotheek sluiten"
          >
            <X className="w-6 h-6 text-gray-600" aria-hidden="true" />
            <span className="sr-only">Sluiten</span>
          </Button>
        </header>

        {showScanner ? (
          <div className="flex-1 overflow-y-auto">
            <div className="p-6">
              {!scannedItem ? (
                <>
                  <div className="mb-4">
                    <button
                      onClick={() => setShowScanner(false)}
                      className="text-blue-600 hover:text-blue-700 font-medium"
                    >
                      ← Terug
                    </button>
                  </div>
                  <div className="mb-4">
                    <p className="text-gray-700 mb-4 text-center">
                      Scan een ISBN (boek) of BlinkQR code (materiaal)
                    </p>
                    <UniversalScanner
                      onBookScan={handleScan}
                      onMaterialScan={handleScan}
                      scanningFor="all"
                    />
                  </div>
                  {confirming && (
                    <div className="text-center py-4">
                      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
                      <p className="text-gray-600 mt-2">Item zoeken...</p>
                    </div>
                  )}
                  {error && (
                    <div className="flex items-center gap-2 p-4 bg-red-50 text-red-700 rounded-lg">
                      <AlertCircle className="w-5 h-5" />
                      <span>{error}</span>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-center">
                  <div className="mb-6">
                    {scannedItem.type === 'book' ? (
                      <BookOpen className="w-16 h-16 text-blue-600 mx-auto mb-4" />
                    ) : (
                      <Package className="w-16 h-16 text-green-600 mx-auto mb-4" />
                    )}
                    <h3 className="text-xl font-bold text-gray-900 mb-2">
                      {scannedItem.title}
                    </h3>
                    <p className="text-gray-600 mb-6">
                      {scannedItem.type === 'book' ? 'Boek' : 'Materiaal'} toevoegen aan je bibliotheek?
                    </p>
                  </div>
                  <div className="flex gap-4 justify-center">
                    <Button
                      variant="secondary"
                      onClick={handleCancelScan}
                      disabled={confirming}
                    >
                      Annuleren
                    </Button>
                    <Button
                      onClick={handleConfirm}
                      disabled={confirming}
                    >
                      {confirming ? 'Bezig...' : 'Bevestigen'}
                    </Button>
                  </div>
                  {error && (
                    <div className="flex items-center gap-2 p-4 bg-red-50 text-red-700 rounded-lg mt-4">
                      <AlertCircle className="w-5 h-5" />
                      <span>{error}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            <div className="p-6 space-y-6">
              {loading ? (
                <div className="text-center py-12">
                  <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
                </div>
              ) : (
                <>
                  <section aria-labelledby="my-books-heading">
                    <div className="flex items-center mb-3">
                      <BookOpen className="w-5 h-5 text-blue-600 mr-2" aria-hidden="true" />
                      <h3 id="my-books-heading" className="text-lg font-semibold text-gray-900">
                        Mijn Boeken ({books.length})
                      </h3>
                    </div>
                    {books.length === 0 ? (
                      <p className="text-gray-500 text-center py-6">Geen geleende boeken</p>
                    ) : (
                      <div
                        className="flex gap-3 overflow-x-auto pb-2 -mx-6 px-6 scrollbar-thin scrollbar-thumb-gray-300 scrollbar-track-gray-100"
                        role="list"
                        aria-label="Geleende boeken"
                      >
                        {books.map((book) => (
                          <div
                            key={book.id}
                            className={`flex-shrink-0 bg-white border-2 rounded-lg overflow-hidden shadow-sm hover:shadow-md transition-all ${
                              selectedBook?.id === book.id ? 'border-blue-500 ring-2 ring-blue-200' : 'border-gray-200'
                            }`}
                            style={{ width: '140px' }}
                            role="listitem"
                          >
                            <button
                              onClick={() => handleBookClick(book)}
                              className="w-full text-left focus:ring-4 focus:ring-blue-300 focus:outline-none"
                              aria-label={`Selecteer boek ${book.title} door ${book.author}${selectedBook?.id === book.id ? ', geselecteerd' : ''}`}
                            >
                              {(book.custom_cover_url || book.cover_image_url) ? (
                                <img
                                  src={book.custom_cover_url || book.cover_image_url}
                                  alt={`Kaft van ${book.title}`}
                                  className="w-full h-36 object-cover"
                                />
                              ) : (
                                <div className="w-full h-36 bg-gray-100 flex items-center justify-center">
                                  <BookOpen className="w-10 h-10 text-gray-400" aria-hidden="true" />
                                </div>
                              )}
                              <div className="p-2">
                                <h4 className="font-semibold text-xs text-gray-900 line-clamp-2 leading-tight">
                                  {book.title}
                                </h4>
                                <p className="text-[10px] text-gray-600 mt-0.5 line-clamp-1">{book.author}</p>
                              </div>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="border-t border-gray-200 pt-4" aria-labelledby="my-materials-heading">
                    <div className="flex items-center mb-3">
                      <Package className="w-5 h-5 text-green-600 mr-2" aria-hidden="true" />
                      <h3 id="my-materials-heading" className="text-lg font-semibold text-gray-900">
                        Mijn Materialen ({materials.length})
                      </h3>
                    </div>
                    {materials.length === 0 ? (
                      <p className="text-gray-500 text-center py-6">Geen geleende materialen</p>
                    ) : (
                      <div
                        className="flex gap-3 overflow-x-auto pb-2 -mx-6 px-6 scrollbar-thin scrollbar-thumb-gray-300 scrollbar-track-gray-100"
                        role="list"
                        aria-label="Geleende materialen"
                      >
                        {materials.map((material) => (
                          <div
                            key={material.id}
                            className={`flex-shrink-0 bg-white border-2 rounded-lg overflow-hidden shadow-sm hover:shadow-md transition-all ${
                              selectedMaterial?.id === material.id ? 'border-green-500 ring-2 ring-green-200' : 'border-gray-200'
                            }`}
                            style={{ width: '140px' }}
                            role="listitem"
                          >
                            <button
                              onClick={() => handleMaterialClick(material)}
                              className="w-full text-left focus:ring-4 focus:ring-green-300 focus:outline-none"
                              aria-label={`Selecteer materiaal ${material.title}${material.description ? `, ${material.description}` : ''}${selectedMaterial?.id === material.id ? ', geselecteerd' : ''}`}
                            >
                              {material.photo_url ? (
                                <img
                                  src={material.photo_url}
                                  alt={`Foto van ${material.title}`}
                                  className="w-full h-36 object-cover"
                                />
                              ) : (
                                <div className="w-full h-36 bg-gray-100 flex items-center justify-center">
                                  <Package className="w-10 h-10 text-gray-400" aria-hidden="true" />
                                </div>
                              )}
                              <div className="p-2">
                                <h4 className="font-semibold text-xs text-gray-900 line-clamp-2 leading-tight">
                                  {material.title}
                                </h4>
                                {material.description && (
                                  <p className="text-[10px] text-gray-600 mt-0.5 line-clamp-2 leading-tight">
                                    {material.description}
                                  </p>
                                )}
                              </div>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        )}

        {!showScanner && !selectedBook && !selectedMaterial && (
          <footer className="p-6 border-t border-gray-200 flex-shrink-0">
            <Button
              onClick={() => setShowScanner(true)}
              className="w-full"
              aria-label="Scan nieuw boek of materiaal"
            >
              <Scan className="w-5 h-5 mr-2" aria-hidden="true" />
              Nieuw item scannen
            </Button>
          </footer>
        )}

        {selectedBook && !showScanner && (
          <footer className="p-6 border-t border-gray-200 space-y-3 flex-shrink-0" role="group" aria-label="Boek acties">
            <div className="flex gap-3">
              <Button
                onClick={handleStartReading}
                className="flex-1 bg-green-600 hover:bg-green-700"
                aria-label={`Begin met lezen van ${selectedBook.title}`}
              >
                <BookOpen className="w-5 h-5 mr-2" aria-hidden="true" />
                Ik lees
              </Button>
              <Button
                onClick={handleReturnBook}
                variant="secondary"
                className="flex-1"
                aria-label={`Lever ${selectedBook.title} in`}
              >
                Inleveren
              </Button>
            </div>
            <Button
              onClick={() => setSelectedBook(null)}
              variant="secondary"
              className="w-full"
              aria-label="Boek selectie annuleren"
            >
              Annuleren
            </Button>
          </footer>
        )}

        {selectedMaterial && !showScanner && (
          <footer className="p-6 border-t border-gray-200 space-y-3 flex-shrink-0" role="group" aria-label="Materiaal acties">
            <Button
              onClick={handleReturnMaterial}
              className="w-full"
              aria-label={`Lever ${selectedMaterial.title} in`}
            >
              Inleveren
            </Button>
            <Button
              onClick={() => setMaterial(null)}
              variant="secondary"
              className="w-full"
              aria-label="Materiaal selectie annuleren"
            >
              Annuleren
            </Button>
          </footer>
        )}
      </div>

      {showReadingModal && selectedBook && hash && (
        <ReadingSessionModal
          book={selectedBook}
          studentId={studentId}
          accessHash={hash}
          onClose={() => setShowReadingModal(false)}
          onComplete={handleReadingComplete}
        />
      )}

      {showReturnModal && hash && (selectedBook || selectedMaterial) && (
        <ReturnItemModal
          item={
            selectedBook
              ? {
                  id: selectedBook.id,
                  title: selectedBook.title,
                  type: 'book' as const,
                  student_book_id: selectedBook.student_book_id,
                  cover_image_url: selectedBook.custom_cover_url || selectedBook.cover_image_url
                }
              : {
                  id: selectedMaterial!.id,
                  title: selectedMaterial!.title,
                  type: 'material' as const,
                  material_loan_id: selectedMaterial!.material_loan_id,
                  photo_url: selectedMaterial!.photo_url
                }
          }
          studentId={studentId}
          accessHash={hash}
          onClose={() => setShowReturnModal(false)}
          onComplete={handleReturnComplete}
        />
      )}
    </div>
  );
}
