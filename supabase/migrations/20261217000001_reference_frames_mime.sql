-- Allow the worker to store extracted keyframe images next to reference videos.
update storage.buckets
   set allowed_mime_types = array[
     'video/mp4',
     'video/quicktime',
     'video/webm',
     'video/x-matroska',
     'image/jpeg',
     'image/png'
   ]
 where id = 'references';
