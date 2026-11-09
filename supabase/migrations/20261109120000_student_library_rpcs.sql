/*
  Student library (Bibliotheek / Boeker) through hash-checked functions.

  Students use the public WebWijzer without a Supabase login, and books,
  student_books, school_materials and school_material_loans no longer have anon
  policies. These functions give a student access to their own school's items
  and their own loans only, identified by students.access_hash. Stock is changed
  in the same transaction as the loan, under a row lock.

  Also makes student_books the only table for book loans: active and past rows
  from book_loans are copied over. book_loans itself is left untouched.
*/

-- The student's current loans
CREATE OR REPLACE FUNCTION public.webwijzer_library(p_hash text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_student uuid := public.webwijzer_student_id(p_hash);
BEGIN
  IF v_student IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'books', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', b.id,
        'title', b.title,
        'author', b.author,
        'cover_image_url', b.cover_image_url,
        'custom_cover_url', b.custom_cover_url,
        'borrowed_at', sb.borrowed_at,
        'student_book_id', sb.id
      ) ORDER BY sb.borrowed_at DESC)
      FROM student_books sb
      JOIN books b ON b.id = sb.book_id
      WHERE sb.student_id = v_student AND sb.returned_at IS NULL
    ), '[]'::jsonb),
    'materials', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.id,
        'title', m.title,
        'description', m.description,
        'photo_url', m.photo_url,
        'blink_code', m.blink_code,
        'loaned_at', l.loaned_at,
        'material_loan_id', l.id
      ) ORDER BY l.loaned_at DESC)
      FROM school_material_loans l
      JOIN school_materials m ON m.id = l.material_id
      WHERE l.student_id = v_student AND l.returned_at IS NULL
    ), '[]'::jsonb)
  );
END;
$$;

-- Look up a scanned ISBN or BlinkQR code within the student's school
CREATE OR REPLACE FUNCTION public.webwijzer_library_find(p_hash text, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_student uuid := public.webwijzer_student_id(p_hash);
  v_school uuid;
  v_code text;
  v_isbn text;
  v_book books%ROWTYPE;
  v_material school_materials%ROWTYPE;
BEGIN
  IF v_student IS NULL OR COALESCE(btrim(p_code), '') = '' THEN
    RETURN NULL;
  END IF;

  SELECT school_id INTO v_school FROM students WHERE id = v_student;
  v_code := upper(regexp_replace(btrim(p_code), '^.*blinkqr\.app/qr/', '', 'i'));
  v_isbn := regexp_replace(v_code, '[^0-9X]', '', 'g');

  SELECT * INTO v_material
  FROM school_materials
  WHERE school_id = v_school AND upper(blink_code) = v_code
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'type', 'material',
      'id', v_material.id,
      'title', v_material.title,
      'available', v_material.is_available AND v_material.available_copies > 0,
      'already_borrowed', EXISTS (
        SELECT 1 FROM school_material_loans
        WHERE material_id = v_material.id AND student_id = v_student AND returned_at IS NULL
      )
    );
  END IF;

  IF v_isbn = '' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_book
  FROM books
  WHERE school_id = v_school
    AND (
      upper(regexp_replace(isbn, '[^0-9Xx]', '', 'g')) = v_isbn
      OR isbn_13 = v_isbn
      OR upper(isbn_10) = v_isbn
    )
  ORDER BY (isbn = v_isbn) DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'type', 'book',
    'id', v_book.id,
    'title', v_book.title,
    'available', COALESCE(v_book.available_copies, 0) > 0,
    'already_borrowed', EXISTS (
      SELECT 1 FROM student_books
      WHERE book_id = v_book.id AND student_id = v_student AND returned_at IS NULL
    )
  );
END;
$$;

-- Borrow a book or material. status: ok | not_found | unavailable | already_borrowed
CREATE OR REPLACE FUNCTION public.webwijzer_library_borrow(p_hash text, p_type text, p_item_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_student uuid := public.webwijzer_student_id(p_hash);
  v_school uuid;
  v_book books%ROWTYPE;
  v_material school_materials%ROWTYPE;
  v_loan uuid;
BEGIN
  IF v_student IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  SELECT school_id INTO v_school FROM students WHERE id = v_student;

  IF p_type = 'book' THEN
    SELECT * INTO v_book FROM books
    WHERE id = p_item_id AND school_id = v_school
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'not_found');
    END IF;

    IF EXISTS (
      SELECT 1 FROM student_books
      WHERE book_id = v_book.id AND student_id = v_student AND returned_at IS NULL
    ) THEN
      RETURN jsonb_build_object('status', 'already_borrowed');
    END IF;

    IF COALESCE(v_book.available_copies, 0) <= 0 THEN
      RETURN jsonb_build_object('status', 'unavailable');
    END IF;

    INSERT INTO student_books (student_id, book_id, status)
    VALUES (v_student, v_book.id, 'current')
    RETURNING id INTO v_loan;

    UPDATE books SET available_copies = available_copies - 1 WHERE id = v_book.id;

  ELSIF p_type = 'material' THEN
    SELECT * INTO v_material FROM school_materials
    WHERE id = p_item_id AND school_id = v_school
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'not_found');
    END IF;

    IF EXISTS (
      SELECT 1 FROM school_material_loans
      WHERE material_id = v_material.id AND student_id = v_student AND returned_at IS NULL
    ) THEN
      RETURN jsonb_build_object('status', 'already_borrowed');
    END IF;

    IF NOT v_material.is_available OR v_material.available_copies <= 0 THEN
      RETURN jsonb_build_object('status', 'unavailable');
    END IF;

    INSERT INTO school_material_loans (material_id, student_id)
    VALUES (v_material.id, v_student)
    RETURNING id INTO v_loan;

    UPDATE school_materials
    SET available_copies = available_copies - 1,
        is_available = available_copies - 1 > 0
    WHERE id = v_material.id;

  ELSE
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  RETURN jsonb_build_object('status', 'ok', 'loan_id', v_loan);
END;
$$;

-- Return one of the student's own loans, with optional feedback. status: ok | not_found
CREATE OR REPLACE FUNCTION public.webwijzer_library_return(
  p_hash text,
  p_type text,
  p_loan_id uuid,
  p_rating integer DEFAULT NULL,
  p_emotion text DEFAULT NULL,
  p_text text DEFAULT NULL,
  p_audio_url text DEFAULT NULL,
  p_photo_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_student uuid := public.webwijzer_student_id(p_hash);
  v_item uuid;
  v_rating integer := CASE WHEN p_rating BETWEEN 1 AND 5 THEN p_rating END;
  v_text text := NULLIF(left(btrim(COALESCE(p_text, '')), 5000), '');
  v_emotion text := CASE WHEN p_emotion IN ('happy', 'love', 'neutral', 'sad') THEN p_emotion END;
  -- Only accept files from this project's own feedback buckets
  v_audio text := CASE WHEN p_audio_url LIKE 'https://%/storage/v1/object/public/feedback-audio/%' THEN p_audio_url END;
  v_photo text := CASE WHEN p_photo_url LIKE 'https://%/storage/v1/object/public/feedback-photos/%' THEN p_photo_url END;
BEGIN
  IF v_student IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF p_type = 'book' THEN
    SELECT book_id INTO v_item FROM student_books
    WHERE id = p_loan_id AND student_id = v_student AND returned_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'not_found');
    END IF;

    UPDATE student_books SET returned_at = now(), status = 'returned' WHERE id = p_loan_id;

    UPDATE books
    SET available_copies = LEAST(COALESCE(total_copies, 1), COALESCE(available_copies, 0) + 1)
    WHERE id = v_item;

    IF v_rating IS NOT NULL OR v_emotion IS NOT NULL OR v_text IS NOT NULL
       OR v_audio IS NOT NULL OR v_photo IS NOT NULL THEN
      INSERT INTO book_reviews (student_id, book_id, student_book_id, rating, emotion, review_text, audio_url, photo_url)
      VALUES (v_student, v_item, p_loan_id, v_rating, v_emotion, v_text, v_audio, v_photo)
      ON CONFLICT (student_id, book_id) DO UPDATE SET
        student_book_id = EXCLUDED.student_book_id,
        rating = EXCLUDED.rating,
        emotion = EXCLUDED.emotion,
        review_text = EXCLUDED.review_text,
        audio_url = EXCLUDED.audio_url,
        photo_url = EXCLUDED.photo_url,
        updated_at = now();
    END IF;

  ELSIF p_type = 'material' THEN
    SELECT material_id INTO v_item FROM school_material_loans
    WHERE id = p_loan_id AND student_id = v_student AND returned_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'not_found');
    END IF;

    UPDATE school_material_loans SET returned_at = now() WHERE id = p_loan_id;

    UPDATE school_materials
    SET available_copies = LEAST(total_copies, available_copies + 1),
        is_available = true
    WHERE id = v_item;

    IF v_text IS NOT NULL OR v_audio IS NOT NULL OR v_photo IS NOT NULL THEN
      INSERT INTO material_feedback (material_loan_id, material_id, student_id, text_feedback, audio_url, photo_url)
      VALUES (p_loan_id, v_item, v_student, v_text, v_audio, v_photo);
    END IF;

  ELSE
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  RETURN jsonb_build_object('status', 'ok');
END;
$$;

-- Log a finished reading session on one of the student's own loans. status: ok | not_found
CREATE OR REPLACE FUNCTION public.webwijzer_library_log_reading(
  p_hash text,
  p_student_book_id uuid,
  p_duration_minutes integer,
  p_manual boolean,
  p_end_page integer,
  p_emotion text,
  p_audio_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_student uuid := public.webwijzer_student_id(p_hash);
  v_book uuid;
BEGIN
  IF v_student IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  SELECT book_id INTO v_book FROM student_books
  WHERE id = p_student_book_id AND student_id = v_student AND returned_at IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  INSERT INTO reading_sessions (
    student_book_id, student_id, book_id, start_time, end_time,
    duration_minutes, manual_duration, end_page, emotion, audio_url
  )
  VALUES (
    p_student_book_id, v_student, v_book, now(), now(),
    GREATEST(0, LEAST(COALESCE(p_duration_minutes, 0), 1440)),
    COALESCE(p_manual, false),
    p_end_page,
    CASE WHEN p_emotion IN ('happy', 'love', 'neutral', 'sad') THEN p_emotion END,
    CASE WHEN p_audio_url LIKE 'https://%/storage/v1/object/public/reading-audio/%' THEN p_audio_url END
  );

  RETURN jsonb_build_object('status', 'ok');
END;
$$;

-- Teacher screens: change stock in one statement so simultaneous scans can't overwrite
-- each other. Runs with the caller's rights, so the books RLS policies still apply.
CREATE OR REPLACE FUNCTION public.adjust_book_available_copies(p_book_id uuid, p_delta integer)
RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path TO 'public'
AS $$
  UPDATE books
  SET available_copies = GREATEST(0, LEAST(COALESCE(total_copies, 1), COALESCE(available_copies, 0) + p_delta))
  WHERE id = p_book_id;
$$;

REVOKE ALL ON FUNCTION public.webwijzer_library(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.webwijzer_library_find(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.webwijzer_library_borrow(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.webwijzer_library_return(text, text, uuid, integer, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.webwijzer_library_log_reading(text, uuid, integer, boolean, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.adjust_book_available_copies(uuid, integer) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.webwijzer_library(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webwijzer_library_find(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webwijzer_library_borrow(text, text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webwijzer_library_return(text, text, uuid, integer, text, text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webwijzer_library_log_reading(text, uuid, integer, boolean, integer, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_book_available_copies(uuid, integer) TO authenticated;

-- Copy loans made through the teacher scan screen, skipping a loan the student already
-- has open in student_books so it isn't listed twice.
INSERT INTO student_books (student_id, book_id, borrowed_at, returned_at, status, created_at)
SELECT l.student_id, l.book_id, l.borrowed_at, l.returned_at,
       CASE WHEN l.returned_at IS NULL THEN 'current' ELSE 'returned' END,
       l.created_at
FROM book_loans l
WHERE NOT EXISTS (
  SELECT 1 FROM student_books sb
  WHERE sb.student_id = l.student_id
    AND sb.book_id = l.book_id
    AND (sb.borrowed_at = l.borrowed_at OR (l.returned_at IS NULL AND sb.returned_at IS NULL))
);

-- The old teacher return button set status without a return date
UPDATE student_books SET returned_at = now()
WHERE status = 'returned' AND returned_at IS NULL;
